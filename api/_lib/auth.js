// api/_lib/auth.js
// Vérification du JWT Supabase pour les endpoints appelés par le frontend.
// Le frontend envoie "Authorization: Bearer <access_token>" (voir src/utils/api.js).
// Note Vercel : tout fichier/dossier préfixé par "_" n'est PAS exposé comme endpoint.

import { createClient } from '@supabase/supabase-js'

function getAnonClient() {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('Variables VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY manquantes')
  return createClient(url, key)
}

/**
 * Vérifie le Bearer token de la requête auprès de Supabase Auth.
 * Renvoie { user, token } si la session est valide.
 * Sinon répond 401 et renvoie null — l'appelant doit alors return immédiatement.
 */
export async function requireUser(req, res) {
  const header = req.headers['authorization'] || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) {
    res.status(401).json({ error: 'Authentification requise' })
    return null
  }
  const { data: { user }, error } = await getAnonClient().auth.getUser(token)
  if (error || !user) {
    res.status(401).json({ error: 'Session invalide ou expirée' })
    return null
  }
  return { user, token }
}

/**
 * Client Supabase agissant avec l'identité de l'utilisateur connecté :
 * PostgREST applique la RLS avec son JWT (aucune clé service nécessaire).
 */
export function getUserSupabase(token) {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
}
