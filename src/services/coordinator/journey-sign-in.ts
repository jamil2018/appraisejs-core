import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { accountSchema, readAutomationAccount, saveAutomationAccount } from '@/lib/automation-account'
import { getAppManagedAnalysisCorrection } from './app-managed-analysis-correction'
import { readBrowserGrant, checkBrowserScope } from './analysis-browser-grant'
import { manageExplorationSession, projectSession } from './project-exploration-session'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'

export const signInRequest = z
  .object({
    journeyId: z.string().min(1).max(200),
    expectedStateHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    attemptId: z.string().min(1).max(200),
    failureHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    command: z.discriminatedUnion('type', [
      z.object({ type: z.literal('read') }).strict(),
      z.object({ type: z.literal('open') }).strict(),
      z.object({ type: z.literal('disconnect'), id: z.string().uuid() }).strict(),
      z.object({ type: z.literal('approve'), id: z.string().uuid(), account: accountSchema.optional() }).strict(),
    ]),
  })
  .strict()

export async function journeySignIn(
  human: typeof trustedHumanCoordinatorSession,
  project: string,
  input: z.infer<typeof signInRequest>,
  client: PrismaClient,
) {
  const scope = { journeyId: input.journeyId, targetProjectId: project }
  const correction = await getAppManagedAnalysisCorrection(scope, client)
  if (
    human !== trustedHumanCoordinatorSession ||
    !correction?.signInRequired ||
    correction.stateHash !== input.expectedStateHash ||
    correction.attemptId !== input.attemptId ||
    correction.failureHash !== input.failureHash
  )
    throw new Error('STALE')
  const saved = await readBrowserGrant(client, scope)
  if (!saved?.grant.onDemandSignIn) throw new Error('STALE')
  const { grant } = saved
  await checkBrowserScope(client, scope, grant)
  const env = await client.environment.findFirstOrThrow({
    where: { id: grant.environmentId, targetProjectId: project, archivedAt: null, scopeVersion: grant.scopeVersion },
    select: { name: true, credentialState: true, username: true },
  })
  const accountScope = { targetProjectId: project, environmentId: grant.environmentId, baseUrl: grant.baseUrl }
  const { command } = input
  const current = projectSession(project, grant)
  const existing = env.credentialState !== 'NONE' || !!env.username
  if (command.type === 'approve') {
    if (!current || current.id !== command.id || current.ready) throw new Error('STALE')
    if (command.account) {
      if (existing) throw new Error('STALE')
      await checkBrowserScope(client, scope, grant)
    }
  }
  const session =
    command.type === 'read'
      ? current
      : await manageExplorationSession(
          human,
          project,
          grant,
          command.type,
          command.type === 'open' ? undefined : command.id,
          {
            startPath: grant.startPath,
            beforeApprove: () => {
              if (command.type === 'approve' && command.account) saveAutomationAccount(accountScope, command.account)
            },
          },
        )
  let account: 'configured' | 'available' | 'unavailable' = existing ? 'configured' : 'unavailable'
  if (session && !existing) {
    try {
      account = readAutomationAccount(accountScope) ? 'configured' : 'available'
    } catch {
      account = 'unavailable'
    }
  }
  return { environment: env.name, origin: new URL(grant.baseUrl).origin, session, account }
}

// Revocation follows the saved project/environment grant, even when the failed
// attempt is no longer recoverable. Only the recovery path can open or approve.
export async function readJourneyAccess(scope: { journeyId: string; targetProjectId: string }, client: PrismaClient) {
  const saved = await readBrowserGrant(client, scope)
  if (!saved?.grant.onDemandSignIn) return null
  const { grant } = saved
  const session = projectSession(scope.targetProjectId, grant)
  if (!session?.ready) return null
  const environment = await client.environment.findFirst({
    where: {
      id: grant.environmentId,
      targetProjectId: scope.targetProjectId,
      archivedAt: null,
      scopeVersion: grant.scopeVersion,
    },
    select: { name: true, baseUrl: true },
  })
  if (!environment || new URL(environment.baseUrl).href !== grant.baseUrl) return null
  return { grant, id: session.id, environment: environment.name, origin: new URL(grant.baseUrl).origin }
}

export async function disconnectJourneyAccess(
  human: typeof trustedHumanCoordinatorSession,
  scope: { journeyId: string; targetProjectId: string },
  id: string,
  client: PrismaClient,
) {
  const access = await readJourneyAccess(scope, client)
  if (!access || access.id !== id) throw new Error('SESSION_CHANGED')
  await manageExplorationSession(human, scope.targetProjectId, access.grant, 'disconnect', id)
}
