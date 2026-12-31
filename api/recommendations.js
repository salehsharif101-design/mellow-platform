// The employer's side of "Mellow picks": what the dashboard card shows, and
// recording a shortlist or skip. Requires a signed-in session, and only ever
// acts on the caller's own company (as owner or active team member).

import { createClient } from '@supabase/supabase-js'
import { getServiceClient, unwrap } from './_lib/db.js'
import { employerCards, decideRecommendation } from './_lib/recommendations.js'

function getAnonClient() {
  return createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body)
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

async function employerIdFor(supabase, userId) {
  const owned = unwrap(await supabase.from('employer_profiles').select('id').eq('user_id', userId).maybeSingle())
  if (owned) return owned.id
  const membership = unwrap(
    await supabase.from('employer_team_members').select('employer_id').eq('user_id', userId).eq('status', 'active').maybeSingle(),
  )
  return membership?.employer_id || null
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')

  function send(status, body) {
    res.statusCode = status
    res.end(JSON.stringify(body))
  }

  if (req.method !== 'POST') return send(405, { error: 'Method not allowed' })

  let body
  try {
    body = await readJsonBody(req)
  } catch {
    return send(400, { error: 'Invalid JSON body' })
  }

  const authToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!authToken) return send(401, { error: 'Missing authorization token' })

  try {
    const { data: userData, error: userError } = await getAnonClient().auth.getUser(authToken)
    if (userError || !userData?.user) return send(401, { error: 'Invalid or expired session' })

    const supabase = getServiceClient()
    const employerId = await employerIdFor(supabase, userData.user.id)
    if (!employerId) return send(403, { error: 'Not an employer account' })

    const { action, roleId, candidateId, decision } = body
    if (action === 'cards') return send(200, { cards: await employerCards(supabase, employerId) })
    if (action === 'decide') return send(200, await decideRecommendation(supabase, employerId, roleId, candidateId, decision))
    return send(400, { error: 'Unknown action' })
  } catch (err) {
    return send(500, { error: err.message })
  }
}
