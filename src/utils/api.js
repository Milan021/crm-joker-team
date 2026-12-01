import { supabase } from '../supabase'

/**
 * fetch() vers les endpoints /api/* avec le jeton de session Supabase.
 * Les endpoints refusent toute requête sans JWT valide (voir api/_lib/auth.js).
 */
export async function apiFetch(path, options = {}) {
  const { data: { session } } = await supabase.auth.getSession()
  const headers = { ...(options.headers || {}) }
  if (session?.access_token) {
    headers.Authorization = `Bearer ${session.access_token}`
  }
  return fetch(path, { ...options, headers })
}
