// api/_lib/digest-point.js (logique extraite de api/point-quotidien.js)
// Cron quotidien : email « Faire le point » à Milan — dossiers dormants,
// questions ciblées rédigées par Kimi, pipeline en un coup d'œil.
// Envoi via l'Outlook connecté (Microsoft Graph). Jamais de relance client :
// seul destinataire = Milan lui-même.
// Déclenchement : Vercel Cron (voir vercel.json) ou appel manuel avec CRON_SECRET.

import { createClient } from '@supabase/supabase-js'
import { chatCompletion } from './kimi.js'
import { sendMail } from './outlook.js'

function daysSince(dateStr) {
  if (!dateStr) return null
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000)
}

export async function runPointDigest(req, res) {
  const authHeader = req.headers['authorization']
  const cronSecret = process.env.CRON_SECRET
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  try {
    const supabase = createClient(
      process.env.VITE_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY // clé service : contourne la RLS (cron serveur)
    )

    // 1. Opportunités actives, les plus dormantes d'abord
    const { data: opps, error } = await supabase
      .from('opportunites')
      .select('id, name, type, status, montant, probabilite, notes, last_contact_date, freelance_name, contact_id, created_at')
      .not('status', 'in', '("gagne","perdu")')
      .limit(50)
    if (error) throw new Error(`opportunites: ${error.message}`)

    const actives = (opps || [])
      .map(o => ({ ...o, jours_sans_contact: daysSince(o.last_contact_date || o.created_at) }))
      .sort((a, b) => (b.jours_sans_contact ?? 99999) - (a.jours_sans_contact ?? 99999))

    if (!actives.length) {
      return res.status(200).json({ message: 'Aucune opportunité active — email non envoyé' })
    }

    // Compte Outlook connecté (mono-utilisateur : première ligne) — nécessaire pour l'envoi
    const { data: tokenRow, error: tokenErr } = await supabase
      .from('outlook_tokens')
      .select('user_id, email')
      .limit(1)
      .single()
    if (tokenErr || !tokenRow) {
      return res.status(200).json({ message: 'Outlook non connecté — digest non envoyé. Connecter Outlook depuis le chat.' })
    }

    // 2. Contacts associés
    const contactIds = [...new Set(actives.map(o => o.contact_id).filter(Boolean))]
    let contactsById = {}
    if (contactIds.length) {
      const { data: contacts } = await supabase.from('contacts').select('id, name, company').in('id', contactIds)
      contactsById = Object.fromEntries((contacts || []).map(c => [c.id, c]))
    }
    const top5 = actives.slice(0, 5).map(o => ({
      ...o,
      contact: o.contact_id ? contactsById[o.contact_id] || null : null,
    }))

    // 3. Kimi rédige les questions du jour
    const msg = await chatCompletion([
      {
        role: 'system',
        content: `Tu es l'assistant commercial de Joker Team (ESN de freelances IT). Tu rédiges l'email quotidien « Faire le point » pour Milan, le fondateur. Style : direct, commercial, en français, concis.`,
      },
      {
        role: 'user',
        content: `Voici les 5 opportunités actives les plus dormantes du CRM (données réelles) :\n\n${JSON.stringify(top5, null, 2)}\n\nRédige le contenu de l'email du matin :\n1. Une phrase d'intro (ton réveil commercial, sans mollesse)\n2. Pour chacun des 3 dossiers les plus dormants : nom, montant, jours sans contact, puis 1-2 questions ciblées à Milan (contact récent ? dossier vivant ? prochaine étape ?)\n3. Une ligne de clôture invitant à répondre dans le chatbot du CRM (onglet Assistant IA)\nRéponds en texte brut structuré, sans markdown (pas de ** ni de #).`,
      },
    ])

    // 4. Email HTML
    const dateStr = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
    const corps = (msg.content || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')
    const lignes = actives.slice(0, 10).map(o =>
      `<tr>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${o.name}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${(o.montant || 0).toLocaleString('fr-FR')} €</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right;color:${(o.jours_sans_contact ?? 0) > 60 ? '#dc2626' : '#666'}">${o.jours_sans_contact ?? '—'} j</td>
      </tr>`
    ).join('')

    const html = `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1a1a1a">
  <h2 style="color:#122a33;border-bottom:3px solid #D4AF37;padding-bottom:8px">🎯 Faire le point — ${dateStr}</h2>
  <p style="line-height:1.6">${corps}</p>
  <h3 style="color:#122a33;margin-top:24px">Tes opportunités actives (top 10 par ancienneté)</h3>
  <table style="width:100%;border-collapse:collapse;font-size:14px">
    <tr style="background:#122a33;color:#fff">
      <th style="padding:6px 10px;text-align:left">Dossier</th>
      <th style="padding:6px 10px;text-align:right">Montant</th>
      <th style="padding:6px 10px;text-align:right">Sans contact</th>
    </tr>
    ${lignes}
  </table>
  <p style="color:#666;font-size:12px;margin-top:24px">Réponds aux questions directement dans le panneau Assistant IA du CRM — chaque mise à jour te sera proposée pour validation.</p>
</div>`

    await sendMail(supabase, tokenRow.user_id, {
      destinataire: tokenRow.email, // Milan s'écrit à lui-même — jamais de client
      objet: `🎯 Faire le point — ${actives.length} opportunités actives, ${top5[0].jours_sans_contact ?? '?'} j max sans contact`,
      corpsHtml: html,
    })

    res.status(200).json({ success: true, opportunites_actives: actives.length })
  } catch (error) {
    console.error('[point-quotidien] Erreur:', error)
    res.status(500).json({ error: error.message })
  }
}
