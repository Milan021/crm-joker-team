// scripts/test-chat.mjs
// Harnais de test LOCAL des endpoints /api/chat et /api/chat-action (sans vercel dev).
// Usage :
//   node scripts/test-chat.mjs "email" "mdp" "quel est mon pipeline ?"
//   node scripts/test-chat.mjs "email" "mdp" "note que j'ai relancé Casino" --valider
// Avec --valider : exécute la 1re proposition d'écriture via /api/chat-action
// (comme un clic sur « Valider » dans le chat). ÉCRIT réellement en base.

import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

// Charge .env.local dans process.env (sans dépendance dotenv)
for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
}

const args = process.argv.slice(2)
const autoValidate = args.includes('--valider')
const modePoint = args.includes('--point')
const [email, password, message = 'quel est mon pipeline ?'] = args.filter(a => a !== '--valider' && a !== '--point')
if (!email || !password) {
  console.error('Usage: node scripts/test-chat.mjs <email> <password> [message] [--valider] [--point]')
  process.exit(1)
}

// 1. Connexion Supabase → JWT utilisateur (comme le frontend)
const supabase = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY)
const { data, error } = await supabase.auth.signInWithPassword({ email, password })
if (error) {
  console.error('Échec connexion Supabase:', error.message)
  process.exit(1)
}
const token = data.session.access_token
console.log('✔ Connecté en tant que', data.user.email)

// 2. req/res factices façon Vercel
function makeReqRes(body) {
  const req = { method: 'POST', headers: { authorization: `Bearer ${token}` }, body }
  const captured = {}
  const res = {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this },
    json(payload) { captured.payload = payload },
    end() {},
  }
  return { req, res, captured }
}

// 3. Appel du vrai handler /api/chat
const { default: chatHandler } = await import('../api/chat.js')
console.log(`\n→ Question : ${modePoint ? '[MODE FAIRE LE POINT]' : message}\n`)
const chat = makeReqRes(modePoint ? { message: 'Faire le point', mode: 'faire_le_point', history: [] } : { message, history: [] })
await chatHandler(chat.req, chat.res)

const { reply, pending_actions = [], error: chatError } = chat.captured.payload || {}
if (chatError) {
  console.error('ERREUR:', chatError)
  process.exit(1)
}
console.log(reply)

if (!pending_actions.length) {
  process.exit(0)
}

console.log(`\n── ${pending_actions.length} proposition(s) d'écriture ──`)
pending_actions.forEach((a, i) => console.log(`  ${i + 1}. [${a.kind}] ${a.description}`))

if (!autoValidate) {
  console.log('\n(rien n\'a été écrit — relancer avec --valider pour exécuter la 1re proposition)')
  process.exit(0)
}

// 4. Validation : appel du vrai handler /api/chat-action (comme le clic « Valider »)
const { default: actionHandler } = await import('../api/chat-action.js')
const action = pending_actions[0]
console.log(`\n→ Validation de : ${action.description}`)
const act = makeReqRes({ action: { kind: action.kind, payload: action.payload } })
await actionHandler(action.req ?? act.req, act.res)
console.log(act.captured.payload)
process.exit(0)
