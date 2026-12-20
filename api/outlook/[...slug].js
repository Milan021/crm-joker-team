// API Vercel : /api/outlook/[...slug].js
// Une SEULE fonction serverless pour le flux OAuth Outlook (limite Hobby : 12 fonctions).
//   /api/outlook/auth     → redirige vers le consentement Microsoft (?token=JWT)
//   /api/outlook/callback → échange le code, stocke le refresh token, retour au CRM
//   /api/outlook/status   → statut de connexion (GET authentifié)

import { requireUser, getUserSupabase } from '../_lib/auth.js'
import { getOutlookAuthUrl, exchangeCodeForTokens, getOutlookStatus } from '../_lib/outlook.js'

export default async function handler(req, res) {
  // Les rewrites vercel.json ne remplissent pas req.query.slug → on parse l'URL
  const mode = req.url.split('?')[0].split('/').filter(Boolean).pop()

  if (mode === 'auth') {
    if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })
    // GET depuis une fenêtre navigateur : le JWT arrive en query (?token=...)
    const token = req.query.token
    if (!token) return res.status(401).json({ error: 'Token requis' })
    req.headers.authorization = `Bearer ${token}`
    const auth = await requireUser(req, res)
    if (!auth) return
    const url = await getOutlookAuthUrl(auth.token)
    return res.redirect(url)
  }

  if (mode === 'callback') {
    if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })
    const { code, state, error, error_description } = req.query
    if (error) {
      console.error('OAuth error:', error, error_description)
      return res.redirect('/?outlook=erreur')
    }
    if (!code || !state) return res.status(400).json({ error: 'code/state manquants' })

    // state = JWT Supabase de l'utilisateur (posé par /api/outlook/auth)
    req.headers.authorization = `Bearer ${state}`
    const auth = await requireUser(req, res)
    if (!auth) return

    try {
      const { refreshToken, email, scope } = await exchangeCodeForTokens(code)
      const supabase = getUserSupabase(auth.token)
      const { error: dbError } = await supabase.from('outlook_tokens').upsert({
        user_id: auth.user.id,
        email,
        refresh_token: refreshToken,
        scope,
        updated_at: new Date().toISOString(),
      })
      if (dbError) throw new Error(`outlook_tokens: ${dbError.message}`)
      return res.redirect('/?outlook=connecte')
    } catch (err) {
      console.error('Outlook callback error:', err)
      return res.redirect('/?outlook=erreur')
    }
  }

  if (mode === 'status') {
    if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })
    const auth = await requireUser(req, res)
    if (!auth) return
    const supabase = getUserSupabase(auth.token)
    const status = await getOutlookStatus(supabase, auth.user.id)
    return res.status(200).json(status)
  }

  res.status(404).json({ error: 'Route Outlook inconnue' })
}
