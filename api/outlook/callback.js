// API Vercel : /api/outlook/callback.js
// Retour du consentement Microsoft : échange le code, stocke le refresh token
// dans outlook_tokens (RLS : ligne propre à l'utilisateur), puis retour au CRM.

import { requireUser, getUserSupabase } from '../_lib/auth.js'
import { exchangeCodeForTokens } from '../_lib/outlook.js'

export default async function handler(req, res) {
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

    res.redirect('/?outlook=connecte')
  } catch (err) {
    console.error('Outlook callback error:', err)
    res.redirect('/?outlook=erreur')
  }
}
