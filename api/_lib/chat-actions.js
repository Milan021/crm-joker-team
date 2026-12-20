// api/_lib/chat-actions.js
// Actions d'écriture du chatbot : validation des payloads + exécution.
// Principe du cahier des charges : rien n'écrit sans validation humaine.
// - /api/chat renvoie des "pending_actions" (propositions affichées à l'utilisateur)
// - /api/chat-action exécute une action UNIQUEMENT après clic sur « Valider »
// CHAT_REQUIRE_CONFIRMATION=false (futur) : /api/chat exécute directement.

import { createDraft } from './outlook.js'

// Champs modifiables d'une opportunité via le chatbot (liste blanche stricte)
const OPP_WRITABLE_FIELDS = [
  'status', 'montant', 'probabilite', 'notes', 'last_contact_date',
  'closing_date', 'freelance_name', 'type', 'tjm', 'nb_jours',
]

const INTERACTION_TYPES = ['Appel téléphonique', 'Email envoyé', 'Réunion', 'Devis envoyé', 'Commande reçue', 'Autre']

export const WRITE_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'proposer_maj_opportunite',
      description:
        "Prépare une mise à jour d'une opportunité (statut, montant, notes, date de dernier contact...). N'écrit PAS en base : la proposition est affichée à l'utilisateur qui doit cliquer « Valider ».",
      parameters: {
        type: 'object',
        properties: {
          opportunite_id: { type: 'string', description: "UUID de l'opportunité (obtenu via get_opportunites)." },
          champs: {
            type: 'object',
            description: `Champs à modifier parmi : ${OPP_WRITABLE_FIELDS.join(', ')}. Dates au format AAAA-MM-JJ.`,
          },
          resume: { type: 'string', description: "Résumé en français de la modification proposée, affiché à l'utilisateur." },
        },
        required: ['opportunite_id', 'champs', 'resume'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'proposer_creation_interaction',
      description:
        "Prépare la création d'une interaction (appel, email, réunion, note, relance) liée à une opportunité ou un contact. N'écrit PAS en base : la proposition est affichée à l'utilisateur qui doit cliquer « Valider ».",
      parameters: {
        type: 'object',
        properties: {
          opportunite_id: { type: 'string', description: "UUID de l'opportunité (optionnel)." },
          contact_id: { type: 'string', description: 'UUID du contact (optionnel).' },
          type: { type: 'string', enum: INTERACTION_TYPES, description: "Type d'interaction." },
          notes: { type: 'string', description: "Résumé de l'échange ou contenu de la note." },
          resume: { type: 'string', description: "Résumé en français affiché à l'utilisateur." },
        },
        required: ['type', 'notes', 'resume'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'proposer_brouillon_outlook',
      description:
        "Prépare un BROUILLON d'email Outlook (jamais d'envoi). Ton naturel : ouverture par une question ou un point concret, pas de démarche commerciale agressive. La proposition est affichée à l'utilisateur qui doit cliquer « Valider » pour créer le brouillon.",
      parameters: {
        type: 'object',
        properties: {
          destinataire: {
            type: 'string',
            description: "Adresse email du destinataire UNIQUEMENT si connue (table contacts). Sinon omise : l'utilisateur complètera dans Outlook.",
          },
          objet: { type: 'string', description: "Objet de l'email." },
          corps: { type: 'string', description: "Corps de l'email en texte brut, en français, signature incluse." },
          resume: { type: 'string', description: "Résumé affiché à l'utilisateur (ex. « Brouillon de relance pour Balazs (Dekra) »)." },
        },
        required: ['objet', 'corps', 'resume'],
      },
    },
  },
]

export const WRITE_TOOL_KINDS = {
  proposer_maj_opportunite: 'maj_opportunite',
  proposer_creation_interaction: 'creation_interaction',
  proposer_brouillon_outlook: 'brouillon_outlook',
}

/** Construit la pending_action renvoyée au front (rien n'est exécuté ici). */
export function buildPendingAction(toolName, args) {
  const kind = WRITE_TOOL_KINDS[toolName]
  if (!kind) return null
  return {
    id: crypto.randomUUID(),
    kind,
    payload: args,
    description: args.resume || describeAction(kind, args),
  }
}

function describeAction(kind, args) {
  if (kind === 'maj_opportunite') {
    const champs = Object.entries(args.champs || {})
      .map(([k, v]) => `${k} → ${v}`)
      .join(', ')
    return `Mise à jour opportunité : ${champs}`
  }
  if (kind === 'brouillon_outlook') {
    return `Brouillon Outlook — ${args.objet}${args.destinataire ? ` (à : ${args.destinataire})` : ' (destinataire à compléter)'}`
  }
  return `Nouvelle interaction (${args.type}) : ${args.notes}`
}

/** Valide et nettoie le payload d'une action avant exécution. Lève une Error si invalide. */
export function validateAction(action) {
  if (!action || typeof action !== 'object') throw new Error('Action invalide')
  const { kind, payload } = action
  if (!kind || !payload) throw new Error('Action incomplète (kind/payload)')

  if (kind === 'maj_opportunite') {
    if (!payload.opportunite_id) throw new Error('opportunite_id requis')
    const champs = {}
    for (const [k, v] of Object.entries(payload.champs || {})) {
      if (OPP_WRITABLE_FIELDS.includes(k)) champs[k] = v
    }
    if (!Object.keys(champs).length) throw new Error('Aucun champ modifiable fourni')
    return { kind, opportunite_id: payload.opportunite_id, champs }
  }

  if (kind === 'creation_interaction') {
    if (!payload.opportunite_id && !payload.contact_id) {
      throw new Error('opportunite_id ou contact_id requis')
    }
    const type = INTERACTION_TYPES.includes(payload.type) ? payload.type : 'Autre'
    if (!payload.notes || !String(payload.notes).trim()) throw new Error('notes requises')
    return {
      kind,
      opportunite_id: payload.opportunite_id || null,
      contact_id: payload.contact_id || null,
      type,
      notes: String(payload.notes).trim(),
    }
  }

  if (kind === 'brouillon_outlook') {
    if (!payload.objet?.trim() || !payload.corps?.trim()) throw new Error('objet et corps requis')
    const destinataire = payload.destinataire?.trim()
    if (destinataire && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destinataire)) {
      throw new Error(`Adresse destinataire invalide: ${destinataire}`)
    }
    return {
      kind,
      destinataire: destinataire || null,
      objet: payload.objet.trim(),
      corps: payload.corps.trim(),
    }
  }

  throw new Error(`Type d'action inconnu: ${kind}`)
}

/** Exécute une action validée (RLS appliquée via le JWT utilisateur) et journalise. */
export async function executeAction(supabase, userId, action) {
  const clean = validateAction(action)

  if (clean.kind === 'maj_opportunite') {
    const { error } = await supabase
      .from('opportunites')
      .update(clean.champs)
      .eq('id', clean.opportunite_id)
    if (error) throw new Error(`maj_opportunite: ${error.message}`)

    // Journalisation de l'écriture
    await supabase.from('interactions').insert([{
      opportunite_id: clean.opportunite_id,
      type: 'Autre',
      notes: `✏️ Mise à jour via assistant IA : ${Object.entries(clean.champs).map(([k, v]) => `${k} → ${v}`).join(', ')}`,
      created_by: userId,
    }])

    return { success: true, message: 'Opportunité mise à jour.' }
  }

  // creation_interaction
  if (clean.kind === 'brouillon_outlook') {
    try {
      const draft = await createDraft(supabase, userId, clean)
      return {
        success: true,
        message: `Brouillon créé dans Outlook (dossier Brouillons)${clean.destinataire ? ` pour ${clean.destinataire}` : ' — destinataire à compléter'}. Aucun envoi ne sera fait sans toi.`,
        webLink: draft.webLink,
      }
    } catch (err) {
      if (err.code === 'OUTLOOK_NON_CONNECTE') {
        throw new Error("Outlook n'est pas connecté : clique sur le bouton 📧 du panneau de chat pour connecter ton compte, puis revalide.")
      }
      throw err
    }
  }

  const { error } = await supabase.from('interactions').insert([{
    opportunite_id: clean.opportunite_id,
    contact_id: clean.contact_id,
    type: clean.type,
    notes: clean.notes,
    created_by: userId,
  }])
  if (error) throw new Error(`creation_interaction: ${error.message}`)

  // Comme dans l'app : une interaction sur une opportunité met à jour la date de dernier contact
  if (clean.opportunite_id) {
    await supabase
      .from('opportunites')
      .update({ last_contact_date: new Date().toISOString().split('T')[0] })
      .eq('id', clean.opportunite_id)
  }

  return { success: true, message: 'Interaction enregistrée.' }
}
