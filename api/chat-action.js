// API Vercel : /api/chat-action.js
// Exécute une action d'écriture du chatbot UNIQUEMENT après validation
// explicite de l'utilisateur (clic sur « Valider » dans le panneau de chat).

import { requireUser, getUserSupabase } from './_lib/auth.js'
import { executeAction } from './_lib/chat-actions.js'

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization')
  if (req.method === 'OPTIONS') return res.status(200).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const auth = await requireUser(req, res)
  if (!auth) return

  try {
    const { action } = req.body
    if (!action) return res.status(400).json({ error: 'Action requise' })

    const supabase = getUserSupabase(auth.token)
    const result = await executeAction(supabase, auth.user.id, action)

    res.status(200).json(result)
  } catch (error) {
    console.error('Chat action error:', error)
    res.status(400).json({ error: error.message })
  }
}
