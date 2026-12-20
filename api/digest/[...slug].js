// API Vercel : /api/digest/[...slug].js
// Une SEULE fonction serverless pour les deux crons quotidiens (limite Hobby : 12 fonctions).
//   /api/digest/signaux → digest veille RSS (ex api/digest-signaux.js)
//   /api/digest/point   → email « Faire le point » (ex api/point-quotidien.js)

import { runVeilleDigest } from '../_lib/digest-veille.js'
import { runPointDigest } from '../_lib/digest-point.js'

export default async function handler(req, res) {
  // Les rewrites vercel.json ne remplissent pas req.query.slug → on parse l'URL
  const mode = req.url.split('?')[0].split('/').filter(Boolean).pop()
  if (mode === 'point') return runPointDigest(req, res)
  return runVeilleDigest(req, res)
}
