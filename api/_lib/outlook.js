// api/_lib/outlook.js
// Connexion Outlook via Microsoft Graph — MSAL côté serveur, secrets en env.
// V1 : lecture des derniers échanges avec un contact + création de brouillons.
// JAMAIS d'envoi d'email (uniquement POST /me/messages = brouillon).

import { ConfidentialClientApplication } from '@azure/msal-node'

const SCOPES = ['Mail.Read', 'Mail.ReadWrite', 'Mail.Send', 'offline_access', 'User.Read']
const REDIRECT_URI =
  process.env.AZURE_REDIRECT_URI || 'https://crm.joker-team.fr/api/outlook/callback'

function getCca() {
  const { AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, AZURE_TENANT_ID } = process.env
  if (!AZURE_CLIENT_ID || !AZURE_CLIENT_SECRET || !AZURE_TENANT_ID) {
    throw new Error('Variables AZURE_CLIENT_ID / AZURE_CLIENT_SECRET / AZURE_TENANT_ID manquantes')
  }
  return new ConfidentialClientApplication({
    auth: {
      clientId: AZURE_CLIENT_ID,
      clientSecret: AZURE_CLIENT_SECRET,
      authority: `https://login.microsoftonline.com/${AZURE_TENANT_ID}`,
    },
  })
}

/** URL de consentement Microsoft. `state` transporte le JWT Supabase de l'utilisateur. */
export function getOutlookAuthUrl(state) {
  return getCca().getAuthCodeUrl({
    scopes: SCOPES,
    redirectUri: REDIRECT_URI,
    state,
    prompt: 'select_account',
  })
}

/** Échange le code OAuth contre un refresh token, stocké ensuite en base. */
export async function exchangeCodeForTokens(code) {
  const cca = getCca()
  const result = await cca.acquireTokenByCode({ code, scopes: SCOPES, redirectUri: REDIRECT_URI })
  const cache = JSON.parse(cca.getTokenCache().serialize())
  const refreshToken = Object.values(cache.RefreshToken || {})[0]?.secret
  if (!refreshToken) {
    throw new Error("Refresh token absent de la réponse Microsoft (scope offline_access manquant ?)")
  }
  return { refreshToken, email: result.account?.username || null, scope: result.scopes?.join(' ') }
}

async function getAccessToken(refreshToken) {
  const result = await getCca().acquireTokenByRefreshToken({ refreshToken, scopes: SCOPES })
  if (!result) throw new Error('Token Outlook expiré ou révoqué — reconnecte Outlook depuis le chat')
  return result.accessToken
}

async function getTokenForUser(supabase, userId) {
  const { data, error } = await supabase
    .from('outlook_tokens')
    .select('refresh_token, email')
    .eq('user_id', userId)
    .single()
  if (error || !data) {
    const err = new Error('OUTLOOK_NON_CONNECTE')
    err.code = 'OUTLOOK_NON_CONNECTE'
    throw err
  }
  return { accessToken: await getAccessToken(data.refresh_token), email: data.email }
}

export async function getOutlookStatus(supabase, userId) {
  try {
    const { email } = await getTokenForUser(supabase, userId)
    return { connected: true, email }
  } catch (err) {
    if (err.code === 'OUTLOOK_NON_CONNECTE') return { connected: false }
    return { connected: false, error: err.message }
  }
}

/**
 * Crée un BROUILLON dans Outlook (POST /me/messages crée un message non envoyé).
 * Destinataire renseigné seulement si l'adresse est connue — sinon l'utilisateur complète.
 */
export async function createDraft(supabase, userId, { destinataire, objet, corps }) {
  const { accessToken } = await getTokenForUser(supabase, userId)
  const message = {
    subject: objet,
    body: { contentType: 'Text', content: corps },
    toRecipients: destinataire ? [{ emailAddress: { address: destinataire } }] : [],
  }
  const resp = await fetch('https://graph.microsoft.com/v1.0/me/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(message),
  })
  if (!resp.ok) {
    const errText = await resp.text()
    console.error('Graph createDraft error:', resp.status, errText)
    throw new Error(`Erreur Microsoft Graph (${resp.status})`)
  }
  const draft = await resp.json()
  return { id: draft.id, webLink: draft.webLink }
}

/** Derniers échanges email avec un contact (contexte avant relance). */
export async function getEmailsWithContact(supabase, userId, emailContact, limite = 5) {
  const { accessToken } = await getTokenForUser(supabase, userId)
  const url =
    'https://graph.microsoft.com/v1.0/me/messages' +
    `?$search=%22${encodeURIComponent(emailContact)}%22` +
    `&$top=${Math.min(limite, 10)}` +
    '&$select=subject,from,toRecipients,receivedDateTime,sentDateTime,bodyPreview,isDraft'
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!resp.ok) {
    const errText = await resp.text()
    console.error('Graph getEmails error:', resp.status, errText)
    throw new Error(`Erreur Microsoft Graph (${resp.status})`)
  }
  const data = await resp.json()
  return (data.value || []).map(m => ({
    objet: m.subject,
    de: m.from?.emailAddress?.address,
    date: m.receivedDateTime || m.sentDateTime,
    extrait: m.bodyPreview?.slice(0, 300),
  }))
}

/**
 * Envoie un email via Outlook (POST /me/sendMail).
 * Réservé au digest quotidien automatique — le chatbot, lui, ne crée que des BROUILLONS.
 */
export async function sendMail(supabase, userId, { destinataire, objet, corpsHtml }) {
  const { accessToken } = await getTokenForUser(supabase, userId)
  const resp = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      message: {
        subject: objet,
        body: { contentType: 'HTML', content: corpsHtml },
        toRecipients: [{ emailAddress: { address: destinataire } }],
      },
      saveToSentItems: true,
    }),
  })
  if (!resp.ok) {
    const errText = await resp.text()
    console.error('Graph sendMail error:', resp.status, errText)
    throw new Error(`Erreur Microsoft Graph sendMail (${resp.status})`)
  }
}
