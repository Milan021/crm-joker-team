// API Vercel : /api/outlook/status.js
// Statut de connexion Outlook de l'utilisateur (pour l'affichage dans le chat).

import { requireUser, getUserSupabase } from '../_lib/auth.js'
import { getOutlookStatus } from '../_lib/outlook.js'

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })

  const auth = await requireUser(req, res)
  if (!auth) return

  const supabase = getUserSupabase(auth.token)
  const status = await getOutlookStatus(supabase, auth.user.id)
  res.status(200).json(status)
}
