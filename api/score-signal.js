// api/score-signal.js
// Endpoint de scoring IA — note des articles de 0 à 100 (probabilité d'opportunité
// de staffing pour Joker Team) via claude-sonnet-5.
// Usage : POST { "articles": [{ title, description, url, source, published_at }] }
// Appelé par api/cron/veille-realtime.js et utilisable à la main pour tester.

import { scoreArticlesWithClaude, getSupabase, checkCronAuth } from './_lib/veille.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  if (!checkCronAuth(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({
      error: 'POST uniquement',
      usage: { articles: [{ title: '...', description: '...', url: '...', source: '...', published_at: '...' }] },
    });
  }

  try {
    const articles = Array.isArray(req.body?.articles) ? req.body.articles.slice(0, 30) : null;
    if (!articles || articles.length === 0) {
      return res.status(400).json({ error: 'Body attendu : { "articles": [...] } (1 à 30)' });
    }

    // Croisement avec les contacts CRM (optionnel — n'interrompt pas le scoring)
    let contacts = [];
    try {
      const { data } = await getSupabase()
        .from('contacts')
        .select('nom, prenom, societe, secteur')
        .limit(200);
      contacts = data || [];
    } catch (e) {
      console.warn('[score-signal] contacts illisibles :', e.message);
    }

    const scores = await scoreArticlesWithClaude(articles, contacts);

    return res.status(200).json({
      success: true,
      model: 'claude-sonnet-5',
      articles_recus: articles.length,
      scores,
    });
  } catch (err) {
    console.error('[score-signal] Erreur :', err);
    return res.status(500).json({ error: err.message });
  }
}
