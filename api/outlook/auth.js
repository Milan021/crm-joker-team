// API Vercel : /api/outlook/auth.js
// Point d'entrée de la connexion Outlook : le front ouvre cette URL avec le JWT
// Supabase en paramètre, on redirige vers le consentement Microsoft.
// Le JWT est repassé dans `state` pour identifier l'utilisateur au callback.

import { requireUser } from '../_lib/auth.js'
import { getOutlookAuthUrl } from '../_lib/outlook.js'

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })

  // GET depuis une fenêtre navigateur : le JWT arrive en query (?token=...)
  const token = req.query.token
  if (!token) return res.status(401).json({ error: 'Token requis' })
  req.headers.authorization = `Bearer ${token}`

  const auth = await requireUser(req, res)
  if (!auth) return

  const url = await getOutlookAuthUrl(auth.token)
  res.redirect(url)
}
