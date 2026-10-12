// api/cron/veille-realtime.js
// Worker temps réel (toutes les 15 min) — Joker Team CRM
// Pipeline : RSS → déduplication Supabase → scoring Claude → hot_signals → alerte email (score ≥ 70)
// Déclenchement : Vercel Cron (plan Pro) ou cron externe type cron-job.org
//   GET https://crm.joker-team.fr/api/cron/veille-realtime
//   Header : Authorization: Bearer <CRON_SECRET>

import {
  fetchAllFeeds,
  scoreArticlesWithClaude,
  getSupabase,
  checkCronAuth,
  sendGmail,
} from '../_lib/veille.js';

export const config = { maxDuration: 60 };

const SEUIL_ALERTE = 70;
const MAX_NOUVEAUX_PAR_RUN = 15; // garde-fou timeout + coût Claude
const DEST_EMAIL = 'milan.calic@joker-team.fr';

export default async function handler(req, res) {
  if (!checkCronAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const t0 = Date.now();
  try {
    const supabase = getSupabase();

    // 1. Flux RSS — fenêtre 3h (chevauchement volontaire, la dédup DB fait foi)
    const articles = await fetchAllFeeds({ sinceHours: 3, maxPerFeed: 8 });
    console.log(`[veille-realtime] ${articles.length} articles frais collectés`);
    if (articles.length === 0) {
      return res.status(200).json({ success: true, nouveaux: 0, message: 'Aucun article frais' });
    }

    // 2. Déduplication contre hot_signals (URL unique)
    const urls = articles.map((a) => a.url);
    const { data: existing, error: errSelect } = await supabase
      .from('hot_signals')
      .select('url')
      .in('url', urls);
    if (errSelect) throw new Error(`Supabase select hot_signals : ${errSelect.message}`);

    const known = new Set((existing || []).map((r) => r.url));
    const nouveaux = articles.filter((a) => !known.has(a.url)).slice(0, MAX_NOUVEAUX_PAR_RUN);
    console.log(`[veille-realtime] ${nouveaux.length} nouveaux articles à scorer`);
    if (nouveaux.length === 0) {
      return res.status(200).json({ success: true, articles_lus: articles.length, nouveaux: 0 });
    }

    // 3. Contacts CRM pour le croisement (optionnel)
    let contacts = [];
    try {
      const { data } = await supabase
        .from('contacts')
        .select('nom, prenom, societe, secteur')
        .limit(200);
      contacts = data || [];
    } catch (e) {
      console.warn('[veille-realtime] contacts illisibles :', e.message);
    }

    // 4. Scoring IA (claude-sonnet-5)
    const scores = await scoreArticlesWithClaude(nouveaux, contacts);
    const byIndex = new Map(scores.map((s) => [s.index, s]));

    const clampScore = (v) => {
      const n = Number.parseInt(v, 10);
      return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
    };

    const rows = nouveaux.map((a, i) => {
      const s = byIndex.get(i + 1) || {};
      return {
        title: a.title.slice(0, 300),
        url: a.url,
        source: a.source,
        published_at: a.published_at,
        score: clampScore(s.score),
        entreprise: s.entreprise || null,
        resume: s.resume || null,
        angle: s.angle || null,
        contact_lie: s.contact_lie || null,
      };
    });

    // 5. Persistance — ignore les doublons d'URL (course entre runs)
    const { data: inserted, error: errInsert } = await supabase
      .from('hot_signals')
      .upsert(rows, { onConflict: 'url', ignoreDuplicates: true })
      .select();
    if (errInsert) throw new Error(`Supabase upsert hot_signals : ${errInsert.message}`);

    // 6. Alertes email — nouveaux signaux ≥ 70 + rattrapage des alertes en échec
    //    (ex. Gmail pas encore configuré : les lignes restent alerted=false et sont
    //    renvoyées au prochain run réussi, sans rescoring ni doublon).
    const hot = (inserted || []).filter((r) => r.score >= SEUIL_ALERTE);
    let aAlerter = hot;
    try {
      const { data: enAttente } = await supabase
        .from('hot_signals')
        .select()
        .gte('score', SEUIL_ALERTE)
        .eq('alerted', false);
      const deja = new Set(hot.map((h) => h.id));
      aAlerter = [...hot, ...(enAttente || []).filter((r) => !deja.has(r.id))];
    } catch (e) {
      console.warn('[veille-realtime] lecture des alertes en attente :', e.message);
    }

    let alerteEnvoyee = false;
    let alerteErreur = null;
    if (aAlerter.length > 0) {
      try {
        await sendGmail({
          to: DEST_EMAIL,
          subject: `🔥 ${aAlerter.length} signal${aAlerter.length > 1 ? 'aux' : ''} ≥ ${SEUIL_ALERTE} — Joker Team CRM`,
          html: buildAlertHTML(aAlerter),
        });
        await supabase
          .from('hot_signals')
          .update({ alerted: true })
          .in('id', aAlerter.map((h) => h.id));
        alerteEnvoyee = true;
        console.log(`[veille-realtime] alerte envoyée pour ${aAlerter.length} signal(aux)`);
      } catch (e) {
        // Gmail non configuré ou en échec : on n'interrompt pas le run,
        // les lignes restent alerted=false et repartiront au prochain run.
        alerteErreur = e.message;
        console.warn('[veille-realtime] envoi email en échec (reporté) :', e.message);
      }
    }

    return res.status(200).json({
      success: true,
      articles_lus: articles.length,
      nouveaux_scores: rows.length,
      inseres: (inserted || []).length,
      signaux_chauds: hot.length,
      alerte_envoyee: alerteEnvoyee,
      alerte_erreur: alerteErreur,
      duree_ms: Date.now() - t0,
    });
  } catch (err) {
    console.error('[veille-realtime] Erreur :', err);
    return res.status(500).json({ error: err.message });
  }
}

// ── Email d'alerte temps réel ─────────────────────────────────────────────────

function buildAlertHTML(signals) {
  const cards = signals
    .map(
      (s) => `
      <div style="background:#0d2029;border:1px solid rgba(212,175,55,0.25);border-radius:10px;padding:18px 22px;margin-bottom:14px">
        <div style="font-size:11px;color:#8ba5b0;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px">
          ${s.entreprise || s.source || ''} · score ${s.score}/100
        </div>
        <div style="font-size:15px;color:#e8f4f8;font-weight:600;line-height:1.4;margin-bottom:8px">${s.title}</div>
        ${s.resume ? `<p style="color:#c2d8e0;font-size:13px;line-height:1.6;margin:0 0 10px">${s.resume}</p>` : ''}
        ${s.angle ? `<p style="color:#a8c8d8;font-size:12px;font-style:italic;margin:0 0 10px">Angle : ${s.angle}</p>` : ''}
        ${s.contact_lie ? `<p style="color:#D4AF37;font-size:12px;margin:0 0 10px">Contact CRM lié : ${s.contact_lie}</p>` : ''}
        <a href="${s.url}" style="color:#D4AF37;font-size:12px" target="_blank">Lire l'article →</a>
      </div>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#0a1820;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <div style="max-width:640px;margin:0 auto;padding:28px 16px">
    <div style="text-align:center;margin-bottom:24px">
      <div style="font-size:24px;font-weight:700;color:#D4AF37;letter-spacing:2px">JOKER TEAM</div>
      <div style="font-size:11px;color:#8ba5b0;margin-top:4px;text-transform:uppercase;letter-spacing:1px">Alerte signaux chauds — temps réel</div>
    </div>
    ${cards}
    <div style="text-align:center;margin-top:24px">
      <a href="https://crm.joker-team.fr" style="display:inline-block;background:#D4AF37;color:#0a1820;font-weight:700;font-size:13px;padding:10px 24px;border-radius:8px;text-decoration:none">Ouvrir le CRM →</a>
    </div>
  </div>
</body></html>`;
}
