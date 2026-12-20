// api/_lib/chat-tools.js
// Définitions et exécution des outils de lecture du chatbot (function calling Kimi).
// Toutes les requêtes passent par le client Supabase de l'utilisateur (JWT) → RLS appliquée.

import { getEmailsWithContact } from './outlook.js'

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_opportunites',
      description:
        "Liste les opportunités du CRM avec leur statut, montant, probabilité, date de dernier contact et contact associé. Par défaut : opportunités actives (non gagnées/perdues), triées de la plus ancienne activité à la plus récente.",
      parameters: {
        type: 'object',
        properties: {
          statut: {
            type: 'string',
            description:
              "Filtrer par statut exact (ex. 'proposition', 'negociation', 'gagne', 'perdu'). 'toutes' pour tout y compris gagné/perdu. Par défaut : actives uniquement.",
          },
          tri: {
            type: 'string',
            enum: ['anciennete', 'montant', 'recent'],
            description: "Tri : 'anciennete' (dernier contact le plus vieux d'abord, défaut), 'montant' (décroissant), 'recent' (dernier contact le plus récent d'abord).",
          },
          limite: { type: 'integer', description: 'Nombre max de résultats (défaut 20).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_contacts',
      description:
        "Recherche des contacts par nom ou société. Retourne coordonnées (email, téléphone), poste et date de dernier contact si disponible.",
      parameters: {
        type: 'object',
        properties: {
          recherche: {
            type: 'string',
            description: "Nom, prénom ou société à rechercher. Vide ou absent = tous les contacts (limité).",
          },
          limite: { type: 'integer', description: 'Nombre max de résultats (défaut 20).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_interactions',
      description:
        "Retourne les dernières interactions (appels, emails, rendez-vous, notes) liées à une opportunité ou à un contact, de la plus récente à la plus ancienne.",
      parameters: {
        type: 'object',
        properties: {
          opportunite_id: { type: 'string', description: "UUID de l'opportunité (obtenu via get_opportunites)." },
          contact_id: { type: 'string', description: 'UUID du contact (obtenu via get_contacts).' },
          limite: { type: 'integer', description: 'Nombre max de résultats (défaut 10).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_emails_contact',
      description:
        "Lit les derniers échanges Outlook avec un contact (objet, date, extrait). Utile pour préparer une relance avec du contexte. Nécessite que l'utilisateur ait connecté Outlook.",
      parameters: {
        type: 'object',
        properties: {
          email: { type: 'string', description: "Adresse email du contact (obtenue via get_contacts)." },
          limite: { type: 'integer', description: 'Nombre max de mails (défaut 5).' },
        },
        required: ['email'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_stats_pipeline',
      description:
        "Agrégats du pipeline commercial : montants par statut, nombre d'opportunités actives, CA gagné, pipeline pondéré, opportunités dormantes (sans contact récent).",
      parameters: { type: 'object', properties: {} },
    },
  },
]

const OPP_COLUMNS =
  'id, name, type, status, montant, probabilite, tjm, nb_jours, closing_date, notes, last_contact_date, freelance_name, contact_id, created_at'

function daysSince(dateStr) {
  if (!dateStr) return null
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000)
}

async function getOpportunites(supabase, args = {}) {
  let query = supabase.from('opportunites').select(OPP_COLUMNS)

  if (args.statut && args.statut !== 'toutes') {
    query = query.eq('status', args.statut)
  } else if (!args.statut) {
    query = query.not('status', 'in', '("gagne","perdu")')
  }

  const limite = Math.min(args.limite || 20, 100)
  const { data, error } = await query.limit(limite)
  if (error) throw new Error(`get_opportunites: ${error.message}`)

  const opps = data || []

  // Jointure légère sur les contacts associés
  const contactIds = [...new Set(opps.map(o => o.contact_id).filter(Boolean))]
  let contactsById = {}
  if (contactIds.length) {
    const { data: contacts } = await supabase
      .from('contacts')
      .select('id, name, company')
      .in('id', contactIds)
    contactsById = Object.fromEntries((contacts || []).map(c => [c.id, c]))
  }

  const enriched = opps.map(o => ({
    ...o,
    jours_sans_contact: daysSince(o.last_contact_date || o.created_at),
    contact: o.contact_id ? contactsById[o.contact_id] || null : null,
  }))

  if (args.tri === 'montant') {
    enriched.sort((a, b) => (b.montant || 0) - (a.montant || 0))
  } else if (args.tri === 'recent') {
    enriched.sort((a, b) => (a.jours_sans_contact ?? 99999) - (b.jours_sans_contact ?? 99999))
    enriched.reverse()
  } else {
    // ancienneté : jamais contacté en premier, puis plus vieux d'abord
    enriched.sort((a, b) => (b.jours_sans_contact ?? 99999) - (a.jours_sans_contact ?? 99999))
  }

  return { count: enriched.length, opportunites: enriched }
}

async function getContacts(supabase, args = {}) {
  const limite = Math.min(args.limite || 20, 100)
  let query = supabase
    .from('contacts')
    .select('id, name, company, email, phone, position, is_company, last_contact_date, notes, created_at')
    .limit(limite)

  if (args.recherche) {
    const q = args.recherche.replace(/[%,()]/g, ' ').trim()
    query = query.or(`name.ilike.%${q}%,company.ilike.%${q}%`)
  }

  const { data, error } = await query
  if (error) throw new Error(`get_contacts: ${error.message}`)
  return { count: (data || []).length, contacts: data || [] }
}

async function getInteractions(supabase, args = {}) {
  const limite = Math.min(args.limite || 10, 50)
  let query = supabase
    .from('interactions')
    .select('id, opportunite_id, contact_id, type, notes, created_at')
    .order('created_at', { ascending: false })
    .limit(limite)

  if (args.opportunite_id) query = query.eq('opportunite_id', args.opportunite_id)
  else if (args.contact_id) query = query.eq('contact_id', args.contact_id)

  const { data, error } = await query
  if (error) throw new Error(`get_interactions: ${error.message}`)
  return { count: (data || []).length, interactions: data || [] }
}

async function getStatsPipeline(supabase) {
  const { data: opps, error } = await supabase
    .from('opportunites')
    .select('id, status, montant, probabilite, last_contact_date, created_at')
  if (error) throw new Error(`get_stats_pipeline: ${error.message}`)

  const all = opps || []
  const actives = all.filter(o => !['gagne', 'perdu'].includes(o.status))

  const parStatut = {}
  for (const o of all) {
    const s = o.status || 'inconnu'
    if (!parStatut[s]) parStatut[s] = { count: 0, montant_total: 0 }
    parStatut[s].count += 1
    parStatut[s].montant_total += o.montant || 0
  }

  const dormantes = actives
    .map(o => ({ id: o.id, jours_sans_contact: daysSince(o.last_contact_date || o.created_at) }))
    .filter(o => (o.jours_sans_contact ?? 99999) > 30)
    .sort((a, b) => b.jours_sans_contact - a.jours_sans_contact)

  return {
    nb_opportunites_total: all.length,
    nb_opportunites_actives: actives.length,
    ca_gagne: parStatut['gagne']?.montant_total || 0,
    pipeline_pondere: Math.round(
      actives.reduce((s, o) => s + ((o.montant || 0) * (o.probabilite || 0)) / 100, 0)
    ),
    montants_par_statut: parStatut,
    nb_dormantes_plus_30j: dormantes.length,
    dormantes,
  }
}

const EXECUTORS = {
  get_opportunites: getOpportunites,
  get_contacts: getContacts,
  get_interactions: getInteractions,
  get_stats_pipeline: getStatsPipeline,
  get_emails_contact: (supabase, args, ctx) =>
    getEmailsWithContact(supabase, ctx?.userId, args?.email, args?.limite),
}

/**
 * Exécute un outil demandé par le modèle. Ne lève jamais d'exception :
 * les erreurs sont renvoyées au modèle pour qu'il puisse réagir.
 */
export async function executeTool(supabase, name, args, ctx) {
  const executor = EXECUTORS[name]
  if (!executor) return { error: `Outil inconnu: ${name}` }
  try {
    return await executor(supabase, args || {}, ctx)
  } catch (err) {
    console.error(`Tool ${name} error:`, err)
    if (err.code === 'OUTLOOK_NON_CONNECTE') {
      return { error: "Outlook n'est pas connecté. Dis à Milan de cliquer sur le bouton 📧 Outlook du panneau de chat pour connecter son compte." }
    }
    return { error: err.message }
  }
}
