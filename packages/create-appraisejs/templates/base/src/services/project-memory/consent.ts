import { reviewedPlan, validatePlanningPage } from './planning'
import prisma from '@/config/db-config'
import { randomUUID } from 'node:crypto'
import { bindChatGptPlainReply } from '@/services/conversation/chatgpt-reply-provider'
import { chatGptConnection } from '@/services/provider-connection/chatgpt-connection-service'
import { access, viewFor } from './access'
import { digest, requestSchema } from './contracts'
import { eligibleForScope, type Context, type RequestScope } from './types'
import { memoryTools } from './tools'

// One-use capabilities are deliberately in-process. A restart or another worker fails closed.
// Retain no question, account key, project data or provider output in this cache.
type Grant = { fingerprint: string; expires: number; used: boolean }
const runtime = globalThis as typeof globalThis & { appraiseMemoryGrants?: Map<string, Grant> }
const grants = (runtime.appraiseMemoryGrants ??= new Map<string, Grant>())
export function revoke(token: string) {
  grants.delete(token)
}
function assertGrant(token: string, fingerprint: string) {
  const g = grants.get(token)
  if (!g || g.expires <= Date.now() || g.fingerprint !== fingerprint) throw Error('Expired authorization')
  return g
}
async function validateComposer(context: Context, request: RequestScope, model?: string) {
  validatePlanningPage(request)
  if (request.model && model && request.model !== model) throw Error('Model changed')
  if (request.planning) {
    if (!request.model) throw Error('Select a planning model')
    const { environmentId: id, scopeVersion, baseUrl } = request.planning.browserGrant
    const env = await prisma.environment.findFirstOrThrow({
      where: { id, scopeVersion, targetProjectId: context.projectId, archivedAt: null },
      select: { baseUrl: true },
    })
    if (new URL(env.baseUrl).href !== baseUrl) throw Error('Environment changed')
  }
}
async function resolve(context: Context, input: RequestScope) {
  const request = requestSchema.parse(input)
  const a = await access(context)
  await validateComposer(context, request, a.model)
  const view = await viewFor(a)
  if (!view.canAsk || view.binding !== request.binding || !a.scope.accountKey) throw Error('Binding changed')
  if (request.environmentId && !view.environments.some(e => e.id === request.environmentId))
    throw Error('Environment changed')
  if (request.messageId && !view.messages.some(m => m.id === request.messageId && m.text.trim() === request.question))
    throw Error('Message changed')
  const selected = request.ids.map(id => {
    const e = view.entries.find(row => row.id === id)
    if (!e || !eligibleForScope(e, request.environmentId, request.route)) throw Error('Ineligible source')
    return e
  })
  return {
    a,
    accountKey: a.scope.accountKey,
    request,
    selected,
    sourceVersion: view.sourceVersion,
    fingerprint: digest(a.stamp, request),
  }
}
export async function authorize(context: Context, request: RequestScope) {
  const { fingerprint } = await resolve(context, request)
  const token = randomUUID()
  for (const [id, g] of grants) if (g.expires <= Date.now()) grants.delete(id)
  if (grants.size >= 128) throw Error('Authorization capacity reached')
  grants.set(token, { fingerprint, expires: Date.now() + 120_000, used: false })
  return { token }
}
export async function ask(context: Context, input: RequestScope, token: string) {
  const { a, accountKey, request, selected, sourceVersion, fingerprint } = await resolve(context, input)
  const grant = assertGrant(token, fingerprint)
  if (grant.used) throw Error('Already sent')
  grant.used = true
  try {
    const signal = AbortSignal.timeout(45000)
    const validateMemory = async () => {
      assertGrant(token, fingerprint)
      const scope = await access(context)
      await validateComposer(context, request, scope.model)
      if (scope.stamp !== a.stamp || (await viewFor(scope)).binding !== request.binding) throw Error('Evidence changed')
      assertGrant(token, fingerprint)
    }
    const credentialForTurn = async () => {
      assertGrant(token, fingerprint)
      const credential = await chatGptConnection.readLookupAccessToken(accountKey)
      assertGrant(token, fingerprint)
      return credential
    }
    const bound = await bindChatGptPlainReply(credentialForTurn, signal, request.model ?? a.model)
    if (bound.status !== 'ready') throw Error('Model unavailable')
    const tools = memoryTools(selected, request)
    const result = await bound.send(
      request.question,
      signal,
      undefined,
      tools.registry,
      undefined,
      false,
      validateMemory,
    )
    await validateMemory()
    if (result.status !== 'grounded' || !tools.read()) throw Error('No verified lookup')
    const proposal = tools.proposal()
    if (proposal && !proposal.sourceId && request.messageId) proposal.sourceId = request.messageId
    const missing = tools.read()?.every(e => e.status !== 'ESTABLISHED')
    return {
      answer: result.text + (missing ? '\nClarify the expectation before proposing checks.' : ''),
      proposal,
      plan: request.planning
        ? reviewedPlan(
            { ...request.planning, accountKey, projectId: context.projectId, model: request.model ?? a.model },
            tools.read() ?? [],
            tools.checks(),
            sourceVersion,
          )
        : undefined,
    }
  } finally {
    revoke(token)
  }
}
