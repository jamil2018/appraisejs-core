import { createHash, randomBytes } from 'node:crypto'
import { authorizeInstallation, hasGithubAccount, listGithub } from './github'
import { checkGithubAuth, githubAuth } from './github-registration'
import { ServiceError } from '@/services/shared/errors'

export const githubPath = '/api/automation-repository/github'
const random = () => randomBytes(32).toString('base64url')
type Session = { project: string; origin: string; browser: string; expires: number }
type Flow = Session & { verifier: string }
// Single local server. Restarting it expires outstanding requests.
const pending = new Map<string, Flow>()
function remember(flow: Flow) {
  for (const [key, value] of pending)
    if (value.expires < Date.now() || value.browser === flow.browser) pending.delete(key)
  if (pending.size >= 64) throw new Error('Too many pending authorization requests')
  const state = random()
  pending.set(state, flow)
  return state
}
export async function beginGithub(project: string, origin: string, manage: boolean, signin = false) {
  if (!manage && !signin && hasGithubAccount()) {
    try {
      return { account: await listGithub() }
    } catch (error) {
      if (!(error instanceof ServiceError && error.statusCode === 401)) throw error
    }
  }
  await checkGithubAuth()
  const verifier = random()
  const browser = random()
  const state = remember({ project, origin, browser, verifier, expires: Date.now() + 900000 })
  const params = new URLSearchParams({
    origin,
    state,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  if (signin) params.set('mode', 'signin')
  return { browser, url: githubAuth + '/github/start?' + params }
}

export async function continueGithub(params: URLSearchParams, browser: string | undefined, origin: string) {
  const state = params.get('state') ?? ''
  const flow = pending.get(state)
  if (
    !flow ||
    flow.browser !== browser ||
    flow.origin !== origin ||
    flow.expires <= Date.now() ||
    params.getAll('state').length !== 1
  )
    return null
  pending.delete(state)
  const back = origin + '/collaboration/repository?' + new URLSearchParams({ project: flow.project })
  if (params.has('error')) return back + (params.get('error') === 'pending' ? '&github=pending' : '&github=cancelled')
  const ticket = params.get('ticket')
  if (!ticket || ticket.length > 4096 || params.getAll('ticket').length !== 1) return back + '&github=failed'
  try {
    await authorizeInstallation(ticket, flow.verifier, state)
    return back + '&github=connected'
  } catch {
    return back + '&github=failed'
  }
}
