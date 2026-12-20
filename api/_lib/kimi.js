// api/_lib/kimi.js
// Client minimal pour l'API Kimi (Moonshot) — format OpenAI Chat Completions.
// Clé lue côté serveur uniquement (KIMI_API_KEY), jamais exposée au client.

const KIMI_BASE_URL = process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/v1'
const KIMI_MODEL = process.env.KIMI_MODEL || 'kimi-k3'
const KIMI_REASONING_EFFORT = process.env.KIMI_REASONING_EFFORT || 'low'

function getApiKey() {
  const key = process.env.KIMI_API_KEY
  if (!key) throw new Error('Variable KIMI_API_KEY manquante (créer la clé sur platform.moonshot.ai)')
  return key
}

/**
 * Un appel Chat Completions avec support du tool calling.
 * @param {Array} messages  Messages au format OpenAI (system/user/assistant/tool)
 * @param {Array} tools     Définitions d'outils au format OpenAI (optionnel)
 * @returns {Object} Le choix `message` de la réponse (content et/ou tool_calls)
 */
export async function chatCompletion(messages, tools) {
  const body = {
    model: KIMI_MODEL,
    messages,
    max_tokens: 2000,
    reasoning_effort: KIMI_REASONING_EFFORT,
  }
  if (tools && tools.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }

  // Retry sur 429 : le tier 0 de la plateforme limite à 3 requêtes/minute
  const MAX_RETRIES = 3
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const resp = await fetch(`${KIMI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getApiKey()}`,
      },
      body: JSON.stringify(body),
    })

    if (resp.status === 429 && attempt < MAX_RETRIES) {
      console.warn(`Kimi 429 (tentative ${attempt}/${MAX_RETRIES}) — pause 25 s`)
      await new Promise(r => setTimeout(r, 25000))
      continue
    }

    if (!resp.ok) {
      const errText = await resp.text()
      console.error('Kimi API error:', resp.status, errText)
      throw new Error(`Kimi API error: ${resp.status}`)
    }

    const data = await resp.json()
    const message = data.choices?.[0]?.message
    if (!message) throw new Error('Réponse Kimi vide')
    return message
  }
}
