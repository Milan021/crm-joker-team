// API Vercel : /api/chat.js
// Chatbot IA Joker Team — moteur Kimi (function calling) + données Supabase via RLS
// Écritures : jamais directes. Le modèle produit des propositions (pending_actions)
// que l'utilisateur valide via /api/chat-action. CHAT_REQUIRE_CONFIRMATION=false
// (futur) exécute immédiatement.

import { requireUser, getUserSupabase } from './_lib/auth.js'
import { chatCompletion } from './_lib/kimi.js'
import { TOOL_DEFINITIONS, executeTool } from './_lib/chat-tools.js'
import {
  WRITE_TOOL_DEFINITIONS,
  WRITE_TOOL_KINDS,
  buildPendingAction,
  executeAction,
} from './_lib/chat-actions.js'

const MAX_TOOL_ROUNDS = 6
const ALL_TOOLS = [...TOOL_DEFINITIONS, ...WRITE_TOOL_DEFINITIONS]

const SYSTEM_PROMPT = `Tu es l'assistant commercial de Joker Team, ESN spécialisée dans le placement de freelances IT (notamment Mainframe/COBOL/DB2 et technologies modernes). Tu t'adresses à Milan, le fondateur.

TON RÔLE :
- Répondre aux questions sur les données du CRM (opportunités, contacts, interactions, pipeline)
- Identifier les dossiers dormants et proposer des relances
- Entretenir la connaissance des dossiers : transformer les réponses de Milan en mises à jour du CRM

RÈGLES STRICTES :
- Réponds toujours en français, de façon concise et actionnable, comme un assistant commercial
- Appuie-toi EXCLUSIVEMENT sur les données retournées par tes outils : n'invente jamais un chiffre, un nom ou une date
- Appelle les outils autant que nécessaire avant de répondre ; si une information manque, dis-le clairement
- Montants au format français (ex. 12 300 €)
- Quand tu cites des jours sans contact, base-toi sur le champ jours_sans_contact retourné par les outils

ÉCRITURES — VALIDATION HUMAINE OBLIGATOIRE :
- Tu n'écris JAMAIS directement en base. Quand une réponse de Milan implique une mise à jour (date de contact, statut, montant, note...) ou un nouvel échange, appelle proposer_maj_opportunite ou proposer_creation_interaction
- Ces outils créent une PROPOSITION affichée à Milan avec des boutons Valider / Refuser : dis-lui clairement ce que tu proposes et qu'il doit valider
- Ne propose une écriture que lorsque l'information vient de Milan ou est évidente dans les données — jamais sur spéculation
- Une proposition par modification, pas de rafale : regroupe ce qui concerne le même dossier

RELANCES EMAIL (Outlook) :
- Quand Milan demande de préparer une relance : cherche le contact (get_contacts), lis les derniers échanges si possible (get_emails_contact), puis appelle proposer_brouillon_outlook
- Style des emails : naturel et direct, ouverture par une question ou un point concret, jamais de démarchage agressif. Signe « Milan »
- Rappelle toujours que le brouillon ne sera créé qu'après son clic sur « Valider » et qu'AUCUN email n'est jamais envoyé automatiquement`

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization')
  if (req.method === 'OPTIONS') return res.status(200).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const auth = await requireUser(req, res)
  if (!auth) return

  try {
    const { message, history, mode, confirm_action } = req.body

    // Exécution d'une action validée par l'utilisateur (clic « Valider »)
    // — ex api/chat-action.js, fusionnée ici (limite Hobby : 12 fonctions)
    if (confirm_action) {
      const supabase = getUserSupabase(auth.token)
      try {
        const result = await executeAction(supabase, auth.user.id, confirm_action)
        return res.status(200).json(result)
      } catch (err) {
        return res.status(400).json({ error: err.message })
      }
    }

    if (!message) return res.status(400).json({ error: 'Message requis' })

    const requireConfirmation = process.env.CHAT_REQUIRE_CONFIRMATION !== 'false'
    const supabase = getUserSupabase(auth.token)

    const messages = [{ role: 'system', content: SYSTEM_PROMPT }]
    if (Array.isArray(history)) {
      history.slice(-6).forEach(h => {
        if (h.role === 'user' || h.role === 'assistant') {
          messages.push({ role: h.role, content: h.content })
        }
      })
    }

    // Mode proactif « Faire le point » : on injecte les dossiers dormants réels
    // et le modèle interroge Milan avec 2-3 questions ciblées.
    if (mode === 'faire_le_point') {
      const dormantes = await executeTool(supabase, 'get_opportunites', { tri: 'anciennete', limite: 5 })
      messages.push({
        role: 'user',
        content: `Mode « Faire le point » activé. Voici mes opportunités actives triées de la plus dormante à la plus récente (données réelles) :\n\n${JSON.stringify(dormantes, null, 2)}\n\nConsigne : pose-moi 2 à 3 questions ciblées sur les dossiers les plus dormants (contact récent ? dossier toujours d'actualité ? prochaine étape ?). Une question par dossier, ton direct et commercial. N'écris rien pour l'instant : tu transformeras mes réponses en propositions d'écriture ensuite.`,
      })
    } else {
      messages.push({ role: 'user', content: message })
    }

    const pendingActions = []

    // Boucle tool calling : le modèle demande des outils, on les exécute, on relance.
    let reply = null
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const msg = await chatCompletion(messages, ALL_TOOLS)

      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        messages.push({
          role: 'assistant',
          content: msg.content || '',
          tool_calls: msg.tool_calls,
        })
        for (const call of msg.tool_calls) {
          const name = call.function?.name
          let args = {}
          try {
            args = JSON.parse(call.function?.arguments || '{}')
          } catch {
            console.error('Arguments outil invalides:', call.function?.arguments)
          }

          let result
          if (WRITE_TOOL_KINDS[name]) {
            if (requireConfirmation) {
              // Proposition uniquement — l'utilisateur validera dans le chat
              const action = buildPendingAction(name, args)
              if (action) pendingActions.push(action)
              result = { statut: 'proposition_creee', action_id: action?.id }
            } else {
              // Mode futur : écriture directe
              try {
                result = await executeAction(supabase, auth.user.id, {
                  kind: WRITE_TOOL_KINDS[name],
                  payload: args,
                })
              } catch (err) {
                result = { error: err.message }
              }
            }
          } else {
            result = await executeTool(supabase, name, args, { userId: auth.user.id })
          }

          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(result),
          })
        }
        continue
      }

      reply = msg.content
      break
    }

    if (!reply) {
      reply = "Désolé, je n'ai pas réussi à aboutir. Reformule ta question ?"
    }

    res.status(200).json({ success: true, reply, pending_actions: pendingActions })
  } catch (error) {
    console.error('Chat error:', error)
    res.status(500).json({ error: error.message })
  }
}
