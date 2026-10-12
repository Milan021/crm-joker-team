// api/_lib/veille.js
// Socle partagé de la veille Joker Team :
//   - liste unique des flux RSS (auditée le 22/09/2026)
//   - parsing robuste via rss-parser (RSS 1.0/2.0 + Atom)
//   - scoring IA via Claude (claude-sonnet-5)
//   - client Supabase (service role) + envoi Gmail OAuth2
// Note Vercel : tout fichier/dossier préfixé par "_" n'est PAS exposé comme endpoint.

import Parser from 'rss-parser';
import { createClient } from '@supabase/supabase-js';

// ── Flux RSS audités ──────────────────────────────────────────────────────────
// OK = testé 200 + XML valide le 22/09/2026. Les recherches Google News utilisent
// le format RSS standard (stables, mais non testables depuis un environnement CI).
export const RSS_SOURCES = [
  // Presse IT professionnelle
  { name: 'Le Monde Informatique',        url: 'https://www.lemondeinformatique.fr/flux-rss/rss.xml' },
  { name: 'LMI — Infrastructures',        url: 'https://www.lemondeinformatique.fr/flux-rss/thematique/infrastructures-reseaux/rss.xml' },
  { name: 'Silicon.fr',                   url: 'https://www.silicon.fr/feed' },
  { name: 'Journal du Net',               url: 'https://www.journaldunet.com/rss/' },
  { name: 'LeMagIT',                      url: 'https://www.lemagit.fr/rss/ContentSyndication.xml' },
  { name: 'Next.ink',                     url: 'https://next.ink/feed/rss2' },
  { name: "L'Usine Digitale",             url: 'https://www.usine-digitale.fr/rss' },
  { name: 'InformatiqueNews',             url: 'https://www.informatiquenews.fr/feed' },
  { name: 'IT-Connect',                   url: 'https://www.it-connect.fr/feed/' },
  { name: "Techniques de l'Ingénieur",    url: 'https://www.techniques-ingenieur.fr/actualite/informatique-numerique/feed/' },
  { name: 'GreenIT',                      url: 'https://www.greenit.fr/feed/' },
  { name: 'CNIL',                         url: 'https://www.cnil.fr/fr/rss.xml' },
  { name: 'Planet Mainframe',             url: 'https://planetmainframe.com/feed/' },
  { name: 'Developpez.com',               url: 'https://www.developpez.com/index/rss' },
  { name: 'InfoQ FR',                     url: 'https://feed.infoq.com/fr/' },
  // Recherches Google News ciblées ESN/IT
  { name: 'GN — Transformation digitale', url: 'https://news.google.com/rss/search?q=transformation+digitale+DSI+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Mainframe COBOL',         url: 'https://news.google.com/rss/search?q=mainframe+COBOL+IBM+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Recrutement ESN',         url: 'https://news.google.com/rss/search?q=recrutement+informatique+ESN+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Cloud banque/assurance',  url: 'https://news.google.com/rss/search?q=migration+cloud+banque+assurance+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Projets SI PME/ETI',      url: 'https://news.google.com/rss/search?q=projet+SI+DSI+PME+ETI+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Freelance IT',            url: 'https://news.google.com/rss/search?q=freelance+informatique+2026&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — IA entreprise',           url: 'https://news.google.com/rss/search?q=intelligence+artificielle+entreprise+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Cybersécurité',           url: 'https://news.google.com/rss/search?q=cybersécurité+entreprise+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — ERP / SAP',               url: 'https://news.google.com/rss/search?q=ERP+SAP+migration+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — DSI grandes banques',     url: 'https://news.google.com/rss/search?q=Société+Générale+BNP+Crédit+Agricole+DSI&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Outsourcing IT',          url: 'https://news.google.com/rss/search?q=infrastructure+IT+outsourcing+France&hl=fr&gl=FR&ceid=FR:fr' },
  { name: 'GN — Modernisation legacy',    url: 'https://news.google.com/rss/search?q=legacy+modernisation+systèmes+information&hl=fr&gl=FR&ceid=FR:fr' },
  { name: "GN — Appels d'offres IT",      url: 'https://news.google.com/rss/search?q=prestataire+informatique+appel+offre&hl=fr&gl=FR&ceid=FR:fr' },
];

// ── Lecture RSS ───────────────────────────────────────────────────────────────

const parser = new Parser({
  timeout: 10000,
  headers: { 'User-Agent': 'JokerTeamCRM-Veille/2.0 (+https://crm.joker-team.fr)' },
  customFields: { item: ['dc:date'] },
});

/**
 * Lit tous les flux et retourne les articles normalisés et dédupliqués.
 * @param {number} sinceHours  fenêtre de fraîcheur (articles sans date conservés)
 * @param {number} maxPerFeed  plafond d'articles par flux
 * @returns {Promise<Array<{title, description, url, source, published_at}>>}
 */
export async function fetchAllFeeds({ sinceHours = 24, maxPerFeed = 10 } = {}) {
  const cutoff = Date.now() - sinceHours * 3600_000;

  const results = await Promise.allSettled(
    RSS_SOURCES.map(async (source) => {
      const feed = await parser.parseURL(source.url);
      return (feed.items || [])
        .slice(0, maxPerFeed)
        .map((item) => ({
          title: (item.title || '').replace(/\s+/g, ' ').trim(),
          description: (item.contentSnippet || item.content || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 500),
          url: (item.link || '').trim(),
          source: source.name,
          published_at: item.isoDate || item['dc:date'] || null,
        }))
        .filter((a) => a.title.length > 5 && a.url.startsWith('http'));
    })
  );

  const all = [];
  for (const r of results) {
    if (r.status === 'fulfilled') all.push(...r.value);
    else console.warn('[veille] flux en échec :', r.reason?.message || r.reason);
  }

  const fresh = all.filter(
    (a) => !a.published_at || new Date(a.published_at).getTime() >= cutoff
  );

  // Déduplication intra-run (URL puis titre)
  const seen = new Set();
  return fresh.filter((a) => {
    const urlKey = a.url.toLowerCase();
    const titleKey = a.title.slice(0, 60).toLowerCase();
    if (seen.has(urlKey) || seen.has(titleKey)) return false;
    seen.add(urlKey);
    seen.add(titleKey);
    return true;
  });
}

// ── Scoring IA ────────────────────────────────────────────────────────────────

/**
 * Note chaque article de 0 à 100 (probabilité d'opportunité de staffing pour
 * Joker Team) via claude-sonnet-5. Un seul appel batch, retry sur 429/529/5xx.
 * @returns {Promise<Array<{index, score, entreprise, resume, angle, contact_lie}>>}
 */
export async function scoreArticlesWithClaude(articles, contacts = []) {
  const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
  if (!ANTHROPIC_KEY) throw new Error('ANTHROPIC_API_KEY manquante');
  if (articles.length === 0) return [];

  const contactsCtx = contacts
    .map((c) => `- ${c.nom || ''} ${c.prenom || ''} | Société: ${c.societe || ''} | Secteur: ${c.secteur || ''}`)
    .join('\n');

  const articlesCtx = articles
    .map((a, i) => `[${i + 1}] "${a.title}" — ${a.description} (source : ${a.source})`)
    .join('\n');

  const prompt = `Tu es un assistant commercial pour Joker Team, une ESN française spécialisée dans le placement de freelances IT (Mainframe/COBOL/DB2, Cloud AWS/Azure/GCP, IA/Data, Cybersécurité).

Voici ${articles.length} articles récents de la presse IT française :

${articlesCtx}

Contacts et clients actuels du CRM :
${contactsCtx || 'Aucun contact enregistré'}

Ta mission — pour CHAQUE article :
1. Attribue un score /100 = probabilité que cet article signale une opportunité de staffing pour Joker Team.
   - 80-100 : signal chaud direct (recrutement IT annoncé, migration/mainframe en cours, appel d'offres, levée de fonds avec plan d'embauche, nomination DSI avec feuille de route)
   - 50-79 : signal indirect (transformation digitale, investissement SI, outsourcing)
   - 20-49 : contexte faible (tendance de fond sans acteur identifié)
   - 0-19 : hors sujet (grand public, hardware, sans lien avec une opportunité commerciale)
2. Identifie l'entreprise concernée si elle est nommée (sinon null).
3. Rédige un résumé de 2 phrases max orienté opportunité commerciale.
4. Propose un angle d'approche en 1 phrase (null si score < 50).
5. Si l'entreprise figure dans les contacts CRM, indique le contact lié (sinon null).

Réponds UNIQUEMENT en JSON valide, sans markdown, sans commentaire, avec une entrée par article :
{"scores":[{"index":1,"score":87,"entreprise":"...","resume":"...","angle":"...","contact_lie":"..."}]}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-5',
          max_tokens: 4000,
          messages: [{ role: 'user', content: prompt }],
        }),
      });

      if (res.status === 429 || res.status === 529 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 2000 * Math.pow(2, attempt)));
        continue;
      }

      const data = await res.json();
      const text = data.content?.[0]?.text || '';
      const clean = text.replace(/```json|```/g, '').trim();
      // Extraction robuste : du premier "{" au dernier "}"
      const parsed = JSON.parse(clean.slice(clean.indexOf('{'), clean.lastIndexOf('}') + 1));
      return Array.isArray(parsed.scores) ? parsed.scores : [];
    } catch (e) {
      console.warn(`[veille] scoring Claude, tentative ${attempt + 1} :`, e.message);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 2000 * Math.pow(2, attempt)));
    }
  }
  return [];
}

// ── Supabase (service role — contourne la RLS) ────────────────────────────────

export function getSupabase() {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Variables VITE_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquantes');
  }
  return createClient(url, key);
}

// ── Auth des crons ────────────────────────────────────────────────────────────
// Vercel Cron envoie automatiquement "Authorization: Bearer $CRON_SECRET".
// Si CRON_SECRET n'est pas défini, l'endpoint reste ouvert (même pattern que digest-signaux).
export function checkCronAuth(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  return req.headers['authorization'] === `Bearer ${secret}`;
}

// ── Gmail OAuth2 ──────────────────────────────────────────────────────────────

const FROM_EMAIL = 'majimico@gmail.com';

async function getGmailAccessToken() {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`Gmail token: ${JSON.stringify(data)}`);
  return data.access_token;
}

function buildRawEmail({ from, to, subject, html }) {
  const raw = [
    `From: Joker Team CRM <${from}>`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    html,
  ].join('\r\n');
  return Buffer.from(raw)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Envoie un email HTML via Gmail API. */
export async function sendGmail({ to, subject, html }) {
  const accessToken = await getGmailAccessToken();
  const raw = buildRawEmail({ from: FROM_EMAIL, to, subject, html });
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });
  if (!res.ok) throw new Error(`Gmail send failed: ${await res.text()}`);
  return res.json();
}
