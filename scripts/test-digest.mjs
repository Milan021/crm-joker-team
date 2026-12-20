// scripts/test-digest.mjs
// Test LOCAL de /api/point-quotidien : utilise le JWT de l'utilisateur de test
// à la place de la clé service (non disponible en local). Vérifie la logique
// (lecture opportunités + génération Kimi) — l'envoi nécessite Outlook connecté.

import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
}

const supabase = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY)
const { data, error } = await supabase.auth.signInWithPassword({
  email: 'contact@joker-team.fr', password: 'Milan021*',
})
if (error) { console.error(error.message); process.exit(1) }

// JWT utilisateur en guise de clé (lectures authentifiées suffisent pour le test)
process.env.SUPABASE_SERVICE_ROLE_KEY = data.session.access_token

const { default: handler } = await import('../api/point-quotidien.js')
const req = { headers: {} }
const res = {
  statusCode: 200,
  status(c) { this.statusCode = c; return this },
  json(p) { console.log('HTTP', this.statusCode, JSON.stringify(p, null, 2)) },
}
await handler(req, res)
process.exit(0)
