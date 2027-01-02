import { chatGptTransport, refuseThenRetry } from '@/test/refused-chatgpt-request'
import { retryEndedRequest } from './app-managed-ended-request'
import { getQualityJourneyStatusSnapshot } from './quality-journey-query-service'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import * as analysisContract from './app-managed-analysis-contract'
import { seedHistoricalJourney } from '@/test/historical-journey-fixture'
import { seedPreDesignerHistory } from '@/test/migrated-test-database'
import { getAppManagedAnalysisCorrection, issueAppManagedAnalysisCorrection } from './app-managed-analysis-correction'
import { reserveAgentTurn } from '@/services/provider-connection/agent-control-bus'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'

import { submitConversationMessage } from '@/actions/conversation/conversation-actions'
import {
  confirmQualityJourneyDraftAction,
  createQualityJourneyDraftAction,
} from '@/app/(base)/quality-journeys/quality-journey-actions'
import { hashQualityJourneyRequirement } from '@/lib/quality-journey'
import type { PrismaClient } from '@prisma/client'

import * as analysisService from './quality-journey-analysis-service'
import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createProviderFixture } from '@/test/quality-journey-provider-fixture'
import { getQualityJourney, submitDurableQualityJourneyCommand } from './quality-journey-service'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'
import { startAppManagedAnalysis } from './app-managed-analysis-service'
import { continueAppManagedJourney, drainAppManagedWorkerQueue } from './app-managed-progression-service'
import { AppManagedWorkerCapacityError, withAppManagedWorker } from './app-managed-worker-pool'
import {
  answerQualityJourneyAnalysisQuestion,
  requestQualityJourneyAnalysisRevision,
  getQualityJourneyAnalysis,
} from './quality-journey-analysis-service'
import { formatAnalysisFeedback } from '@/lib/quality-journey/analysis-feedback'
import { toAnalysisRevisionView } from '@/app/(base)/quality-journeys/[journeyId]/quality-journey-view-model'
import { appManagedAnalysisCredential } from './app-managed-analysis-credential'
import {
  getAppManagedAnalysisRetainedRecovery,
  recoverAppManagedAnalysisRetained,
} from './app-managed-analysis-retained-recovery'
import { ServiceError } from '@/services/shared/errors'
import { getQualityJourneyAnalysisDiscoverySetup } from './quality-journey-managed-discovery-setup'
import { getQualityJourneyDiscovery, revalidateQualityJourneyDiscovery } from './quality-journey-discovery-service'

// Each start does SQLite and browser work first, which can pass the 1 second default on a busy CI runner.
const dispatchWait = { timeout: 10_000 }

const entry = vi.hoisted(() => ({
  projectId: '',
  client: undefined as PrismaClient | undefined,
  token: undefined as string | undefined,
  account: 'a'.repeat(64),
  after: [] as Array<() => Promise<unknown>>,
}))
vi.mock('@/config/db-config', async original => {
  const config = await original<typeof import('@/config/db-config')>()
  return {
    ...config,
    default: new Proxy(config.default, {
      get(target, key) {
        const client = entry.client ?? target
        const value = Reflect.get(client, key, client)
        return typeof value === 'function' ? value.bind(client) : value
      },
    }),
  }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', async original => ({
  ...(await original<typeof import('next/server')>()),
  after: (callback: () => Promise<unknown>) => entry.after.push(callback),
}))
vi.mock('@/lib/active-project', () => ({
  requireActiveProjectForMutation: async () => ({ id: entry.projectId }),
}))
vi.mock('@/services/provider-connection/chatgpt-connection-service', async original => ({
  ...(await original<typeof import('@/services/provider-connection/chatgpt-connection-service')>()),
  chatGptConnection: {
    readLookupProfile: async () => (entry.token ? { key: entry.account } : undefined),
    readLookupAccessToken: async (key: string) => (key === entry.account ? entry.token : undefined),
  },
  isChatGptReviewMode: () => false,
  isChatGptConnectionSupported: () => true,
}))
const sender = vi.hoisted(() => ({
  run: vi.fn(),
  grok: vi.fn(),
  claudeRun: vi.fn(),
  claudeBind: vi.fn(),
  handoffFault: '' as '' | 'BEFORE' | 'AFTER' | 'COLLISION',
  publicationFault: false,
  holdSubmission: false,
  submissionBlocked: false,
  releaseSubmission: undefined as (() => void) | undefined,
}))
vi.mock('@/services/provider-connection/cursor-connection-service', async original => ({
  ...(await original<typeof import('@/services/provider-connection/cursor-connection-service')>()),
  bindCursorJourney: async () => ({
    identity: { bundleSha256: 'a'.repeat(64), accountFingerprint: 'b'.repeat(64), protocol: 'cursor-acp/v1' },
    modelOptions: async () => [{ value: 'default[]', label: 'Auto' }],
    run: sender.grok,
    cleanupVerified: () => true,
  }),
}))
vi.mock('./quality-journey-managed-role-delivery', async importOriginal => {
  const actual = await importOriginal<typeof import('./quality-journey-managed-role-delivery')>()
  return {
    ...actual,
    createManagedQualityJourneyRoleDelivery: async (
      ...args: Parameters<typeof actual.createManagedQualityJourneyRoleDelivery>
    ) => {
      const delivery = await actual.createManagedQualityJourneyRoleDelivery(...args)
      return {
        ...delivery,
        invoke: async (call: Parameters<typeof delivery.invoke>[0]) => {
          if (call.toolName === 'quality_journey_analysis_submit' && sender.holdSubmission) {
            sender.submissionBlocked = true
            await new Promise<void>(resolve => {
              sender.releaseSubmission = resolve
            })
          }
          if (call.toolName === 'quality_journey_analysis_submit' && sender.handoffFault === 'BEFORE') {
            sender.handoffFault = ''
            throw new Error('private transport narrative', {
              cause: new ServiceError(
                'Exact canonical submission interrupted.\nhttps://private.example/value',
                'INTERNAL',
              ),
            })
          }
          if (call.toolName === 'quality_journey_analysis_submit' && sender.handoffFault === 'COLLISION')
            throw new Error('Unclassified submission failure')
          const result = await delivery.invoke(call)
          if (call.toolName === 'quality_journey_analysis_submit' && sender.handoffFault === 'AFTER') {
            sender.handoffFault = ''
            throw new Error('Original accepted response was lost')
          }
          return result
        },
      }
    },
  }
})
vi.mock('./quality-journey-analysis-service', async importOriginal => {
  const actual = await importOriginal<typeof import('./quality-journey-analysis-service')>()
  return {
    ...actual,
    publishQualityJourneyAnalysis: async (...args: Parameters<typeof actual.publishQualityJourneyAnalysis>) => {
      const result = await actual.publishQualityJourneyAnalysis(...args)
      if (sender.publicationFault) {
        sender.publicationFault = false
        throw new Error('Original published response was lost')
      }
      return result
    },
  }
})
vi.mock('@/lib/quality-journey/codex-app-server/managed-analysis-sender', () => ({
  runManagedAnalysis: sender.run,
  listManagedCodexModels: async () => [],
  observeManagedAnalysisCleanup: () => ({ state: 'UNKNOWN' }),
  inspectManagedCodexPrerequisites: async () => ({ usableForDispatch: true, state: 'candidate' }),
  classifyManagedAnalysisFailure: () => 'Managed Analysis failed; outcome UNKNOWN',
}))
vi.mock(import('@/services/provider-connection/claude-code-journey-sender'), async importOriginal => ({
  ...(await importOriginal()),
  bindClaudeCodeJourneySender: sender.claudeBind,
}))
const fixtures: Awaited<ReturnType<typeof createProviderFixture>>[] = []
beforeEach(() => {
  sender.run.mockReset()
  sender.claudeRun.mockReset()
  sender.claudeBind.mockReset().mockImplementation(async () => ({
    identity: {
      executableSha256: 'a'.repeat(64),
      accountFingerprint: 'b'.repeat(64),
      protocol: 'claude-code-print/v1',
    },
    run: sender.claudeRun,
  }))
  sender.handoffFault = ''
  sender.publicationFault = false
  sender.holdSubmission = false
  sender.submissionBlocked = false
  sender.releaseSubmission = undefined
})
afterEach(async () => {
  entry.client = undefined
  entry.token = undefined
  entry.account = 'a'.repeat(64)
  entry.after.length = 0
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(fixtures.splice(0).map(f => f.cleanup()))
})

async function ready(
  existing?: Awaited<ReturnType<typeof createProviderFixture>>,
  key = 'real-ui-analysis',
  objective = 'A shopper can pay for an order.',
  environmentIds?: string[],
) {
  const f = existing ?? (await createProviderFixture())
  if (!existing) fixtures.push(f)
  // Historical Journey predating browser permission at Start.
  const created = await seedHistoricalJourney(
    {
      hostingMode: 'APP_SERVER_LOCAL_V1',
      targetProjectId: f.scope.targetProjectId,
      idempotencyKey: key,
      requirement: { objective, context: 'Cards only.', ...(environmentIds && { environmentIds }) },
    },
    f.client,
  )
  const scope = { journeyId: created.journey.journeyId, targetProjectId: f.scope.targetProjectId }
  await submitDurableQualityJourneyCommand(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      ...scope,
      actor: 'USER',
      command: 'SUBMIT_REQUIREMENT',
      commandId: `${key}-submit-brief`,
      idempotencyKey: `${key}-submit-brief`,
      expectedStateHash: created.journey.stateHash,
      inputArtifactRefs: [],
      payload: {
        journeyRevisionId: created.journey.activeRevisionIds.journey,
        requirementHash: (
          await f.client.qualityJourneyRevision.findUniqueOrThrow({
            where: { id: created.journey.activeRevisionIds.journey },
          })
        ).contentHash,
      },
    },
    f.client,
    trustedHumanCoordinatorSession,
  )
  const current = await getQualityJourney(scope, f.client)
  return { ...f, scope, input: { ...scope, expectedStateHash: current.journey.stateHash } }
}

async function readyChatGpt() {
  const f = await ready()
  const model = 'gpt-6.1-sol'
  entry.client = f.client
  entry.token = 'one-fixture-connection'
  await f.client.qualityJourney.update({
    where: { id: f.scope.journeyId },
    data: { managedWorkerProvider: 'CHATGPT', managedWorkerModel: model, managedChatGptAccountKey: entry.account },
  })
  return { f, model }
}

async function readJourneyRetry(f: Awaited<ReturnType<typeof ready>>) {
  return (await getQualityJourneyStatusSnapshot(f.scope)).activity?.providerRetryHash
}

function output(prompt: string, requiredQuestion = false) {
  const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
  return JSON.stringify({
    toolName: 'quality_journey_analysis_submit',
    arguments: {
      idempotencyKey: context.submissionIdempotencyKey,
      ...(context.followup ? { predecessorAnalysisRevisionId: context.followup.predecessorAnalysisRevisionId } : {}),
      charter: {
        charterId: context.followup ? 'real-analysis-charter-2' : 'real-analysis-charter',
        analysisRevisionId: context.followup ? 'real-analysis-revision-2' : 'real-analysis-revision',
        cycleId: context.cycleId,
        requirementRevisionId: context.requirementRevisionId,
        objectives: ['A shopper can pay for an order.'],
        scope: { included: ['Card checkout'], excluded: ['Cash payments'] },
        actors: ['Shopper'],
        requirements: [
          {
            requirementId: 'REQ-PAYMENT',
            statement: 'A shopper pays by card.',
            sourceRefs: Object.keys(context.immutableRequirement.data).map(key => 'intake.' + key),
          },
        ],
        obligations: [
          {
            obligationId: 'OBL-PAYMENT',
            requirementId: 'REQ-PAYMENT',
            statement: 'Card payment creates an order.',
            acceptanceSignals: ['The order confirmation is displayed.'],
          },
        ],
        constraints: ['Cards only.'],
        assumptions: [],
        risks: ['Duplicate payment'],
        acceptanceSignals: ['The order confirmation is displayed.'],
        retiredRequirementIds: [],
        questions: requiredQuestion
          ? [
              {
                questionId: 'QUESTION-CURRENCY',
                prompt: 'Which currency is supported?',
                required: true,
                rationale: 'Currency affects payment validation.',
              },
            ]
          : [],
        resolvedQuestionAnswerIds:
          context.followup?.questions.flatMap((question: { currentAnswer: { data: { answerId: string } } | null }) =>
            question.currentAnswer ? [question.currentAnswer.data.answerId] : [],
          ) ?? [],
      },
    },
  })
}

async function registerExistingDiscoverySetup(
  fixture: Awaited<ReturnType<typeof createProviderFixture>>,
  { reuse, explicit, pageUrl }: { reuse: boolean; explicit: boolean; pageUrl: string },
) {
  if (!reuse) return null
  const {
    client,
    scope: { targetProjectId },
  } = fixture
  const environment = await client.environment.create({
    data: {
      targetProjectId,
      name: 'Staging',
      baseUrl: explicit ? new URL(pageUrl).origin : pageUrl,
    },
  })
  if (explicit) {
    const destination = await client.module.create({ data: { targetProjectId, name: 'Checkout' } })
    await client.locatorGroup.create({
      data: { targetProjectId, name: 'Cart', route: '/cart', moduleId: destination.id },
    })
  }
  return environment
}

describe('local managed Analysis dispatch', () => {
  it.each([
    { reuse: false, explicit: false },
    { reuse: true, explicit: false },
    { reuse: true, explicit: true },
  ])(
    'provisions and freezes an exact page at approval (existing environment: $reuse, URL in brief: $explicit)',
    async ({ reuse, explicit }) => {
      const pageUrl = 'https://checkout.example.test/pay'
      const f = await ready(undefined, 'real-ui-analysis', explicit ? `Test payment at ${pageUrl}` : undefined)
      sender.run.mockImplementation((prompt: string) => output(prompt))
      await startAppManagedAnalysis(f.input, f.client)
      const beforeApproval = await getQualityJourney(f.scope, f.client)
      const revision = (await getQualityJourneyAnalysis(f.scope, f.client)).revisions[0]
      const previousEnvironment = await registerExistingDiscoverySetup(f, { reuse, explicit, pageUrl })
      expect(await getQualityJourneyAnalysisDiscoverySetup(f.scope, f.client)).toEqual(
        reuse
          ? { ready: true, missing: [], suggestedTargetUrl: pageUrl }
          : { ready: false, missing: [], needsTargetUrl: true },
      )
      const decision = {
        ...f.scope,
        schemaVersion: 'appraise.quality-journey/v1',
        actor: 'USER',
        command: 'DECIDE_ANALYSIS',
        commandId: 'approve-with-page',
        idempotencyKey: 'approve-with-page',
        expectedStateHash: beforeApproval.journey.stateHash,
        inputArtifactRefs: [
          {
            kind: 'ANALYSIS_CHARTER_REVISION',
            artifactId: revision.artifact.artifactId,
            revisionId: revision.artifactRevisionId,
            contentHash: revision.contentHash,
          },
        ],
        payload: { revisionId: revision.artifactRevisionId, contentHash: revision.contentHash, decision: 'APPROVED' },
      }
      const approve = (value: typeof decision) =>
        analysisService.decideQualityJourneyAnalysis(value, f.client, trustedHumanCoordinatorSession)
      if (!reuse) {
        await expect(approve(decision)).rejects.toThrow('Which page should this Journey check?')
        expect(await f.client.module.count()).toBe(0)
        expect(await f.client.qualityJourneyAnalysisDecision.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
      }
      const targetDecision = {
        ...decision,
        payload: { ...decision.payload, ...(!reuse ? { discoveryTargetUrl: pageUrl } : {}) },
      }
      await expect(approve(targetDecision)).resolves.toMatchObject({
        outcome: 'COMMITTED',
        successorStage: 'DISCOVERY',
      })
      await expect(approve(targetDecision)).resolves.toMatchObject({ outcome: 'COMMITTED', replayed: true })
      const environment = await f.client.environment.findFirstOrThrow({
        where: { targetProjectId: f.scope.targetProjectId },
      })
      if (previousEnvironment) expect(environment.id).toBe(previousEnvironment.id)
      const route = await f.client.locatorGroup.findFirstOrThrow({
        where: { targetProjectId: f.scope.targetProjectId, route: '/pay' },
      })
      expect(route.route).toBe('/pay')
      expect(await f.client.environment.count({ where: { targetProjectId: f.scope.targetProjectId } })).toBe(1)
      expect(await f.client.locatorGroup.count({ where: { targetProjectId: f.scope.targetProjectId } })).toBe(
        explicit ? 2 : 1,
      )
      expect(await f.client.module.count({ where: { targetProjectId: f.scope.targetProjectId } })).toBe(1)
      const discovery = (await getQualityJourneyDiscovery(f.scope, f.client)).revisions[0]
      expect(JSON.parse(discovery.scoutScopeJson)).toMatchObject({
        environmentIds: [environment.id],
        locatorGroupIds: [route.id],
        routes: ['/pay'],
      })
      await f.client.environment.create({
        data: { targetProjectId: f.scope.targetProjectId, name: 'Unrelated', baseUrl: 'https://another.example.test' },
      })
      await expect(
        revalidateQualityJourneyDiscovery(
          { ...f.scope, expectedActiveDiscoveryRevisionId: discovery.id },
          f.client,
          trustedHumanCoordinatorSession,
        ),
      ).resolves.toBeDefined()
      expect(await f.client.qualityJourneyExecutionConsent.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
    },
  )

  it.each(['CURSOR', 'CLAUDE_CODE'] as const)(
    'continues a confirmed %s analysis across a database reconnect with a complete cold-start prompt',
    async provider => {
      vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
      const run = provider === 'CURSOR' ? sender.grok : sender.claudeRun
      const f = await ready()
      await f.client.qualityJourney.update({
        where: { id: f.scope.journeyId },
        data: { managedWorkerProvider: provider },
      })
      run.mockImplementationOnce((prompt: string) => output(prompt, true))
      const initial = await startAppManagedAnalysis(f.input, f.client)
      const first = run.mock.calls[0]![6]
      expect(first).toMatchObject({ key: expect.stringMatching(/^[a-f0-9]{64}$/), turn: expect.any(String) })
      expect(first.previousTurn).toBeUndefined()
      const reopened = f.connect()
      await answerQualityJourneyAnalysisQuestion(
        {
          idempotencyKey: 'answer-provider-currency',
          answer: {
            schemaVersion: 'appraise.quality-journey/v1',
            ...f.scope,
            analysisRevisionId: initial.analysisRevisionId,
            questionId: 'QUESTION-CURRENCY',
            answerId: 'currency-answer',
            answer: 'GBP',
            actor: 'USER',
          },
        },
        reopened,
        trustedHumanCoordinatorSession,
      )
      const current = await getQualityJourney(f.scope, reopened)
      run.mockImplementationOnce((prompt: string) => output(prompt))
      await startAppManagedAnalysis({ ...f.scope, expectedStateHash: current.journey.stateHash }, reopened)
      const second = run.mock.calls[1]!
      expect(second[6]).toMatchObject({ key: first.key, previousTurn: first.turn })
      expect(second[6].turn).not.toBe(first.turn)
      expect(second[0]).toContain('GBP')
      expect(second[0]).toContain('Cards only.')
      expect(second[0]).toContain(initial.analysisRevisionId)
      expect(run).toHaveBeenCalledTimes(2)
    },
  )

  it('answers an ordinary Journey discussion once, with the reviewed criteria and no state change', async () => {
    const f = await ready()
    entry.client = f.client
    entry.projectId = f.scope.targetProjectId
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CURSOR', managedWorkerModel: 'default[]' },
    })
    sender.grok.mockImplementationOnce((prompt: string) => output(prompt))
    await startAppManagedAnalysis(f.input, f.client)
    const { openJourneyConversation } = await import('../conversation/journey-conversation-service')
    const conversationId = await openJourneyConversation(f.scope, f.client)
    const before = await getQualityJourney(f.scope, f.client)
    const request = {
      projectId: entry.projectId,
      conversationId,
      journeyDiscussion: true as const,
      idempotencyKey: randomUUID(),
      content: 'what happens if we get rid of the test post that you are building the analysis on?',
      context: { kind: 'QUALITY_JOURNEY', id: f.scope.journeyId },
    }
    const { chatReplyProgress } = await import('../conversation/chat-reply-progress')
    const progress = vi.fn()
    sender.grok.mockClear().mockImplementationOnce(async (...args: unknown[]) => {
      const delta = args[5] as (text: string) => void
      delta('Use a stable')
      return 'Use a stable fixture.'
    })
    expect(await chatReplyProgress.run(progress, () => submitConversationMessage(request))).toMatchObject({
      success: true,
    })
    expect(progress.mock.calls.map(([event]) => event)).toEqual(
      expect.arrayContaining([
        { kind: 'preparing', stage: 'account' },
        { kind: 'preparing', stage: 'models' },
        expect.objectContaining({ kind: 'waiting' }),
        expect.objectContaining({ kind: 'delta', text: expect.stringContaining('Use a stable') }),
        expect.objectContaining({ kind: 'settled' }),
      ]),
    )
    expect(await submitConversationMessage(request)).toMatchObject({ success: true })
    expect(sender.grok).toHaveBeenCalledOnce()
    const first = sender.grok.mock.calls[0]!
    expect(first[0]).toContain(request.content)
    expect(first[0]).toContain('A shopper can pay')
    expect(first[0]).toContain('obligations')
    const saved = await f.client.projectConversationMessage.findMany({
      where: { conversationId },
      orderBy: { ordinal: 'desc' },
    })
    expect(saved[0].content).toContain('Use a stable fixture.')
    sender.grok.mockResolvedValueOnce('Seed a post before running.')
    expect(
      await submitConversationMessage({ ...request, idempotencyKey: randomUUID(), content: 'How would that work?' }),
    ).toMatchObject({ success: true })
    expect(sender.grok.mock.calls[1]![6]).toMatchObject({ previousTurn: first[6].turn })
    expect(sender.grok.mock.calls[1]![0]).toContain('Use a stable fixture.')
    expect((await getQualityJourney(f.scope, f.client)).journey.stateHash).toBe(before.journey.stateHash)
    expect(
      await submitConversationMessage({ ...request, idempotencyKey: randomUUID(), conversationId: randomUUID() }),
    ).toMatchObject({ success: false })
    expect(sender.grok).toHaveBeenCalledTimes(2)
  })

  it('retries a closed Grok analyzer in place only after explicit correction', async () => {
    const f = await ready()
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CURSOR' },
    })
    sender.grok
      .mockRejectedValueOnce(new Error('invalid native response'))
      .mockImplementationOnce((prompt: string) => output(prompt))
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const recovery = await getAppManagedAnalysisCorrection(f.scope, f.client)
    expect(recovery).not.toBeNull()
    expect(sender.grok).toHaveBeenCalledTimes(1)
    const issuance = await issueAppManagedAnalysisCorrection({ ...f.input, ...recovery! }, f.client)
    await continueAppManagedJourney({ ...f.scope, expectedStateHash: issuance.expectedStateHash }, f.client)
    expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS_REVIEW')
    expect(sender.grok).toHaveBeenCalledTimes(2)
    expect(sender.grok.mock.calls[1]![6].previousTurn).toBeUndefined()
  })

  it('binds Claude before claim and records its immutable sender identity with the role marker', async () => {
    const f = await ready()
    vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CLAUDE_CODE' },
    })
    sender.claudeRun.mockImplementation((prompt: string) => output(prompt))
    await expect(startAppManagedAnalysis(f.input, f.client)).resolves.toMatchObject({ awaitingAnswers: false })
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS', workItem: f.scope },
    })
    expect(JSON.parse(attempt.managedDispatchIdentityJson!)).toEqual({
      provider: 'CLAUDE_CODE',
      executableSha256: 'a'.repeat(64),
      accountFingerprint: 'b'.repeat(64),
      protocol: 'claude-code-print/v1',
    })
    expect(sender.claudeBind).toHaveBeenCalledOnce()
    expect(sender.claudeRun).toHaveBeenCalledOnce()
    expect(sender.run).not.toHaveBeenCalled()
  })

  it('never claims on failed Claude binding or re-dispatches an UNKNOWN Claude attempt after reconnect and provider change', async () => {
    const f = await ready()
    vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CLAUDE_CODE' },
    })
    sender.claudeBind.mockRejectedValueOnce(new ServiceError('Connect Claude Code in Settings.', 'CONFLICT'))
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('Connect Claude Code')
    expect(await f.client.qualityJourneyWorkAttempt.count({ where: { workItem: f.scope } })).toBe(0)
    sender.claudeRun.mockRejectedValueOnce(new Error('private provider output'))
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({ where: { workItem: f.scope } })
    expect(attempt.dispatchAdapterId).toBe('APP_SERVER_LOCAL_V1_ANALYSIS')
    expect(JSON.parse(attempt.managedDispatchIdentityJson!)).toMatchObject({ provider: 'CLAUDE_CODE' })
    expect(attempt.failureJson).not.toContain('private provider output')
    const reopened = f.connect()
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CODEX' },
    })
    await expect(startAppManagedAnalysis(f.input, reopened)).rejects.toThrow()
    expect(sender.claudeRun).toHaveBeenCalledOnce()
    expect(sender.run).not.toHaveBeenCalled()
  })

  it('keeps duplicate model revision IDs independent across Journeys, including questions and publication', async () => {
    const first = await ready()
    sender.run.mockImplementation((prompt: string) => output(prompt, true))
    await startAppManagedAnalysis(first.input, first.client)
    const second = await ready(first, 'second')
    const result = await startAppManagedAnalysis(second.input, second.client)
    expect(result.analysisRevisionId).toMatch(/^qjar_/)
    expect(
      await first.client.qualityJourneyAnalysisQuestion.count({
        where: { analysisRevisionId: result.analysisRevisionId },
      }),
    ).toBe(1)
    expect(await first.client.qualityJourneyAnalysisRevision.findFirst({ where: first.scope })).toMatchObject({
      id: 'real-analysis-revision',
    })
    await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: 'answer-second',
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          ...second.scope,
          analysisRevisionId: result.analysisRevisionId,
          questionId: 'QUESTION-CURRENCY',
          answerId: 'second-answer',
          answer: 'GBP',
          actor: 'USER',
        },
      },
      second.client,
      trustedHumanCoordinatorSession,
    )
    const current = await getQualityJourney(second.scope, second.client)
    sender.run.mockImplementation((prompt: string) => output(prompt))
    await startAppManagedAnalysis({ ...second.scope, expectedStateHash: current.journey.stateHash }, second.client)
    expect((await getQualityJourney(second.scope, second.client)).journey.stage).toBe('ANALYSIS_REVIEW')
    expect((await getQualityJourney(first.scope, first.client)).journey.stage).toBe('ANALYSIS')
  })

  it('recovers a stranded successor with a proven revision collision after expiry without another provider call', async () => {
    const previous = await ready()
    sender.run.mockImplementationOnce((prompt: string) =>
      output(prompt).replace('real-analysis-revision', 'real-analysis-revision-2'),
    )
    await startAppManagedAnalysis(previous.input, previous.client)
    const f = await ready(previous, 'second')
    sender.run.mockImplementationOnce((prompt: string) => output(prompt, true))
    await startAppManagedAnalysis(f.input, f.client)
    await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: 'answer-second',
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          ...f.scope,
          analysisRevisionId: 'real-analysis-revision',
          questionId: 'QUESTION-CURRENCY',
          answerId: 'second-answer',
          answer: 'GBP',
          actor: 'USER',
        },
      },
      f.client,
      trustedHumanCoordinatorSession,
    )
    const current = await getQualityJourney(f.scope, f.client)
    const request = { ...f.scope, expectedStateHash: current.journey.stateHash }
    sender.handoffFault = 'COLLISION'
    sender.run.mockImplementationOnce((prompt: string) => output(prompt))
    await expect(startAppManagedAnalysis(request, f.client)).rejects.toThrow('UNKNOWN')
    const retained = await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)
    const before = await getQualityJourney(f.scope, f.client)
    const input = { ...f.scope, expectedStateHash: before.journey.stateHash }
    await expect(recoverAppManagedAnalysisRetained({ ...input, ...retained! }, f.client)).rejects.toThrow('preserved')
    sender.handoffFault = ''
    const where = { id: retained!.attemptId }
    const original = await f.client.qualityJourneyWorkAttempt.update({ where, data: { leaseExpiresAt: new Date(0) } })
    // A different Journey took the name between this claim and its dispatch.
    const taken = await f.client.qualityJourneyAnalysisRevision.findUniqueOrThrow({
      where: { id: 'real-analysis-revision-2' },
      select: { createdAt: true },
    })
    await f.client.qualityJourneyWorkAttempt.update({
      where,
      data: { startedAt: new Date(taken.createdAt.getTime() - 1) },
    })
    const recovery = await getAppManagedAnalysisCorrection(f.scope, f.client)
    expect(recovery?.reuseProposalHash).toBe(retained!.candidateHash)
    await expect(
      issueAppManagedAnalysisCorrection({ ...input, ...recovery!, reuseProposalHash: undefined }, f.client),
    ).rejects.toThrow('exact')
    const issuance = await issueAppManagedAnalysisCorrection({ ...input, ...recovery! }, f.client)
    await continueAppManagedJourney({ ...f.scope, expectedStateHash: issuance.expectedStateHash }, f.client)
    expect(sender.run).toHaveBeenCalledTimes(3)
    expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS_REVIEW')
    const successor = await f.client.qualityJourneyAnalysisRevision.findFirstOrThrow({
      where: { ...f.scope, revision: 2 },
      include: { artifact: true },
    })
    expect(successor.predecessorRevisionId).toBe('real-analysis-revision')
    expect(successor.id).toMatch(/^qjar_/)
    expect(JSON.parse(successor.artifact.artifactJson).resolvedQuestionAnswerIds).toEqual(['second-answer'])
    expect((await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where })).failureJson).toBe(
      original.failureJson,
    )
    expect(await getAppManagedAnalysisCorrection(f.scope, f.client)).toBeNull()
    expect(await f.client.qualityJourneyAnalysisDecision.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
  })
  it('does not offer expired pre-acceptance delivery and preserves its proposal for separate correction authority', async () => {
    const f = await ready()
    sender.run.mockImplementation(output)
    sender.handoffFault = 'BEFORE'
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const recovery = await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)
    const attempt = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: recovery!.attemptId } })
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: attempt.id },
      data: { leaseExpiresAt: new Date(0) },
    })
    expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toBeNull()
    await expect(recoverAppManagedAnalysisRetained({ ...f.input, ...recovery! }, f.client)).rejects.toThrow(
      'unused retained',
    )
    const after = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
    expect(after.failureJson).toBe(attempt.failureJson)
    expect(await f.client.qualityJourneyAnalysisRevision.count({ where: f.scope })).toBe(0)
    expect(sender.run).toHaveBeenCalledOnce()
  }, 30_000)
  it('recovers an interrupted retained handoff after its lease expires using original canonical acceptance', async () => {
    const f = await ready()
    sender.run.mockImplementation(output)
    sender.handoffFault = 'AFTER'
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const recovery = await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)
    const attempt = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: recovery!.attemptId } })
    const state = JSON.parse(attempt.failureJson!)
    delete state.stage
    state.handoffPhase = 'CANONICAL_SUBMISSION'
    state.recoveryEligible = false
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: attempt.id },
      data: { failureJson: JSON.stringify(state) },
    })
    expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toBeNull()
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: attempt.id },
      data: { leaseExpiresAt: new Date(0) },
    })
    expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toEqual(recovery)
    const current = await getQualityJourney(f.scope, f.client)
    expect(
      await recoverAppManagedAnalysisRetained(
        { ...f.scope, expectedStateHash: current.journey.stateHash, ...recovery! },
        f.client,
      ),
    ).toMatchObject({ accepted: true, nativeSend: false })
    expect(sender.run).toHaveBeenCalledOnce()
  }, 30_000)

  it.each([false, true])(
    'links the selected environment without rewriting criteria or sending again (legacy rejection %s)',
    async legacy => {
      const fixture = await createProviderFixture()
      fixtures.push(fixture)
      const env = await fixture.client.environment.create({
        data: { targetProjectId: fixture.scope.targetProjectId, name: 'Demo', baseUrl: 'https://example.test' },
      })
      const f = await ready(fixture, 'environment-trace', undefined, [env.id])
      sender.run.mockImplementation((prompt: string) => {
        const call = JSON.parse(output(prompt, true))
        call.arguments.charter.requirements[0].sourceRefs = ['intake.objective', 'intake.context']
        return JSON.stringify(call)
      })
      if (legacy) {
        // Reproduce a pre-fix worker returning the unlinked proposal to the real validator.
        vi.spyOn(analysisContract, 'environmentTraceTarget').mockReturnValueOnce(undefined)
        await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
        const recovery = await getAppManagedAnalysisCorrection(f.scope, f.client)
        expect(recovery).toMatchObject({ environmentTrace: true, reuseProposalHash: expect.any(String) })
        const current = await getQualityJourney(f.scope, f.client)
        const issuance = await issueAppManagedAnalysisCorrection(
          { ...f.scope, expectedStateHash: current.journey.stateHash, ...recovery! },
          f.client,
        )
        await continueAppManagedJourney({ ...f.scope, expectedStateHash: issuance.expectedStateHash }, f.client)
      } else await startAppManagedAnalysis(f.input, f.client)
      const revision = await f.client.qualityJourneyAnalysisRevision.findFirstOrThrow({
        where: f.scope,
        include: { artifact: true },
      })
      const saved = JSON.parse(revision.artifact.artifactJson)
      expect(saved.requirements[0].sourceRefs).toEqual(['intake.objective', 'intake.context', 'intake.environmentIds'])
      expect(saved.questions).toHaveLength(1)
      expect(sender.run).toHaveBeenCalledOnce()
      expect(await f.client.qualityJourneyAnalysisDecision.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
    },
    30000,
  )

  it('preserves a deterministically rejected charter without offering resubmission of the known invalid proposal', async () => {
    const f = await ready()
    sender.run.mockImplementation((prompt: string) => {
      const candidate = JSON.parse(output(prompt))
      candidate.arguments.charter.cycleId = 'outside-assignment'
      return JSON.stringify(candidate)
    })
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toBeNull()
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS', workItem: f.scope },
    })
    const failure = JSON.parse(attempt.failureJson!)
    const current = await getQualityJourney(f.scope, f.client)
    await expect(
      recoverAppManagedAnalysisRetained(
        {
          ...f.scope,
          expectedStateHash: current.journey.stateHash,
          attemptId: attempt.id,
          candidateHash: failure.candidateHash,
        },
        f.client,
      ),
    ).rejects.toThrow('unused retained')
    const after = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
    expect(after.failureJson).toBe(attempt.failureJson)
    expect(failure).toMatchObject({
      rejection: { kind: 'CANONICAL', code: 'CONFLICT' },
      candidate: { arguments: { charter: { cycleId: 'outside-assignment' } } },
    })
    expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toBeNull()
    expect(await f.client.qualityJourneyAnalysisRevision.count({ where: f.scope })).toBe(0)
    expect(sender.run).toHaveBeenCalledOnce()
  }, 30_000)
  it('retains a live proposal without reporting failure or permitting recovery during its original handoff', async () => {
    const f = await ready()
    sender.run.mockImplementation(output)
    sender.holdSubmission = true
    const pending = startAppManagedAnalysis(f.input, f.client)
    try {
      await vi.waitFor(() => expect(sender.submissionBlocked).toBe(true), dispatchWait)
      const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
        where: { dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS', workItem: f.scope },
      })
      const state = JSON.parse(attempt.failureJson!)
      expect(state).toMatchObject({
        handoffPhase: 'CANONICAL_SUBMISSION',
        senderCleanupVerified: true,
        recoveryEligible: false,
      })
      expect(state).not.toHaveProperty('stage')
      expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toBeNull()
      await expect(
        recoverAppManagedAnalysisRetained(
          { ...f.input, attemptId: attempt.id, candidateHash: state.candidateHash },
          f.client,
        ),
      ).rejects.toThrow('unused retained')
    } finally {
      sender.releaseSubmission?.()
    }
    await expect(pending).resolves.toMatchObject({ awaitingAnswers: false })
    expect(sender.run).toHaveBeenCalledOnce()
  }, 30_000)
  it.each(['BEFORE', 'AFTER'] as const)(
    'recovers retained Analysis after %s canonical acceptance without another native request',
    async mode => {
      const f = await ready()
      sender.run.mockImplementation(output)
      sender.handoffFault = mode
      await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
      const recovery = await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)
      expect(recovery).not.toBeNull()
      const attempt = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: recovery!.attemptId } })
      const failure = JSON.parse(attempt.failureJson!)
      const beforeRecovery = await f.client.qualityJourney.findUniqueOrThrow({ where: { id: f.scope.journeyId } })
      expect(beforeRecovery.stage).toBe('ANALYSIS')
      if (mode === 'AFTER') {
        expect(attempt.status).toBe('COMPLETED')
        expect(JSON.parse(beforeRecovery.activeWorkItemIdsJson)).not.toContain(attempt.workItemId)
      } else {
        expect(attempt.status).toBe('IN_PROGRESS')
        expect(JSON.parse(beforeRecovery.activeWorkItemIdsJson)).toContain(attempt.workItemId)
      }
      expect(failure).toMatchObject({
        senderCleanupVerified: true,
        nativeSendStarted: true,
        recoveryEligible: true,
        candidate: { toolName: 'quality_journey_analysis_submit' },
      })
      if (mode === 'BEFORE')
        expect(failure.rejection).toEqual({
          kind: 'CANONICAL',
          code: 'INTERNAL',
          message: 'Exact canonical submission interrupted. [url]',
        })
      expect(attempt.failureJson).not.toContain('private transport narrative')
      const current = await getQualityJourney(f.scope, f.client)
      const request = {
        ...f.scope,
        expectedStateHash: current.journey.stateHash,
        attemptId: recovery!.attemptId,
        candidateHash: recovery!.candidateHash,
      }
      await expect(
        recoverAppManagedAnalysisRetained({ ...request, candidateHash: `sha256:${'0'.repeat(64)}` }, f.client),
      ).rejects.toThrow('unused retained')
      const outcomes = await Promise.allSettled([
        recoverAppManagedAnalysisRetained(request, f.client),
        recoverAppManagedAnalysisRetained(request, f.client),
      ])
      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
      expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1)
      expect(outcomes.find(outcome => outcome.status === 'fulfilled')).toMatchObject({
        value: { accepted: true, nativeSend: false, analysisRevisionId: 'real-analysis-revision' },
      })
      expect(sender.run).toHaveBeenCalledOnce()
      expect(await f.client.qualityJourneyAnalysisRevision.count({ where: f.scope })).toBe(1)
      expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS_REVIEW')
      const resolved = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({
        where: { id: recovery!.attemptId },
      })
      expect(resolved.dispatchAdapterId).toBe('APP_SERVER_LOCAL_V1_ANALYSIS')
      expect(resolved.dispatchStartedAt).toBeNull()
      expect(JSON.parse(resolved.failureJson!)).toMatchObject({
        candidateHash: recovery!.candidateHash,
        canonicalRecoveryUsed: true,
        canonicalRecoveryOutcome: 'ACCEPTED',
      })
      expect(await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)).toBeNull()
      await expect(recoverAppManagedAnalysisRetained(request, f.client)).rejects.toThrow()
    },
    30_000,
  )

  it('reconciles an already published exact revision after its original publication response is lost', async () => {
    const f = await ready()
    sender.run.mockImplementation(output)
    sender.publicationFault = true
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    expect(await f.client.qualityJourneyAnalysisPublication.count()).toBe(1)
    const recovery = await getAppManagedAnalysisRetainedRecovery(f.scope, f.client)
    const current = await getQualityJourney(f.scope, f.client)
    const published = await f.client.qualityJourney.findUniqueOrThrow({ where: { id: f.scope.journeyId } })
    const attempt = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: recovery!.attemptId } })
    expect(published.stage).toBe('ANALYSIS_REVIEW')
    expect(attempt.status).toBe('COMPLETED')
    expect(JSON.parse(published.activeWorkItemIdsJson)).not.toContain(attempt.workItemId)
    expect(
      await recoverAppManagedAnalysisRetained(
        {
          ...f.scope,
          expectedStateHash: current.journey.stateHash,
          attemptId: recovery!.attemptId,
          candidateHash: recovery!.candidateHash,
        },
        f.client,
      ),
    ).toMatchObject({ accepted: true, nativeSend: false })
    expect(await f.client.qualityJourneyAnalysisPublication.count()).toBe(1)
    expect(sender.run).toHaveBeenCalledOnce()
  }, 30_000)
  it('uses the immutable brief and real schema, accepts through the scoped gateway and publishes the normal review gate', async () => {
    const f = await ready()
    sender.run.mockImplementation(async (prompt: string) => output(prompt))
    await expect(startAppManagedAnalysis(f.input, f.client)).resolves.toEqual({
      analysisRevisionId: 'real-analysis-revision',
      awaitingAnswers: false,
    })
    expect(sender.run).toHaveBeenCalledTimes(1)
    const prompt = sender.run.mock.calls[0]![0] as string
    expect(prompt).toContain('A shopper can pay for an order.')
    expect(prompt).toContain('Return exactly one JSON object')
    expect(prompt).toContain('acceptanceSignals')
    expect(prompt).not.toContain('assignmentSecret')
    const current = await getQualityJourney(f.scope, f.client)
    expect(current.journey.stage).toBe('ANALYSIS_REVIEW')
    expect(await f.client.qualityJourneyAnalysisPublication.count({ where: { journeyId: f.scope.journeyId } })).toBe(1)
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it.each(['success', 'transient', 'timeout', 'empty', 'redirect', 'navigation', 'sign-in'])(
    'requires browser evidence for Analysis (%s)',
    async outcome => {
      const observed = ['success', 'transient', 'navigation'].includes(outcome)
      const f = await createProviderFixture()
      fixtures.push(f)
      entry.client = f.client
      entry.projectId = f.scope.targetProjectId
      entry.token = 'one-fixture-connection'
      const model = 'gpt-6.1-sol'
      let modelListed = true
      const posts: string[] = []
      const transport = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer one-fixture-connection')
        if (url === 'https://api.openai.com/v1/models')
          return Response.json({ models: modelListed ? [{ slug: model, visibility: 'list' }] : [] })
        expect(url).toBe('https://api.openai.com/v1/responses')
        const body = JSON.parse(String(init?.body))
        const allowed = ['model', 'store', 'stream', 'instructions', 'input']
        if (posts.length < 2) {
          allowed.push('tools', 'tool_choice', 'parallel_tool_calls', 'include')
          expect(body).toMatchObject({
            tool_choice: 'auto',
            parallel_tool_calls: false,
            tools: [{ type: 'namespace', tools: expect.any(Array) }],
            include: ['reasoning.encrypted_content'],
          })
        }
        if (Object.keys(body).some(key => !allowed.includes(key)) || body.store !== false || body.stream !== true)
          return Response.json({ error: { code: 'subscription_sharing_unsupported_capability' } }, { status: 400 })
        expect(body.model).toBe(model)
        if (posts.length === 1)
          expect(body.input.slice(0, -1)).toMatchObject([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'Reply to hi' },
          ])
        else expect(body.input).toHaveLength(1)
        const message = body.input.at(-1).content
        const analysis = message.includes('TRANSPORT OUTPUT CONTRACT')
        posts.push(analysis ? 'analysis' : message)
        const event = {
          type: 'response.completed',
          response: {
            id: 'same-connection-fixture',
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [
                  {
                    type: 'output_text',
                    text: analysis
                      ? JSON.stringify({ ...JSON.parse(output(message)), threadTitle: 'Product catalogue coverage' })
                      : 'Reply to ' + message,
                  },
                ],
              },
            ],
          },
        }
        return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
      })
      vi.stubGlobal('fetch', transport)
      const base = { projectId: entry.projectId, replySelection: { provider: 'CHATGPT', model } }
      const first = await submitConversationMessage({ ...base, idempotencyKey: randomUUID(), content: 'hi' })
      expect(first.success).toBe(true)
      if (!first.success) throw new Error(first.error)
      await expect(
        submitConversationMessage({
          ...base,
          conversationId: first.conversationId,
          idempotencyKey: randomUUID(),
          content: 'hello',
        }),
      ).resolves.toMatchObject({ success: true })
      expect(
        await f.client.projectConversationMessage.count({
          where: { conversationId: first.conversationId, role: 'APPRAISE' },
        }),
      ).toBe(2)

      expect(
        await f.client.chatTurn.count({
          where: { conversationId: first.conversationId, state: 'completed', active: null },
        }),
      ).toBe(2)
      const browserGrant = {
        environmentId: 'environment-1',
        baseUrl: 'http://127.0.0.1:44081/',
        scopeVersion: 1,
        recheck: true as const,
      }
      if (outcome === 'sign-in') {
        const server = createServer((_req, res) =>
          res.writeHead(200, { 'Content-Type': 'text/html' }).end('<main>Local</main>'),
        )
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        browserGrant.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
        const { chromium } = await import('playwright')
        const launch = chromium.launch.bind(chromium)
        vi.spyOn(chromium, 'launch').mockImplementation(options => launch({ ...options, headless: true }))
        const project = entry.projectId
        onTestFinished(async () => {
          server.close()
          const { projectSession, manageExplorationSession } = await import('./project-exploration-session')
          const active = projectSession(project, browserGrant)
          if (active)
            await manageExplorationSession(
              trustedHumanCoordinatorSession,
              project,
              browserGrant,
              'disconnect',
              active.id,
            )
        })
      }
      await f.client.environment.create({
        data: {
          id: browserGrant.environmentId,
          name: 'Local',
          targetProjectId: entry.projectId,
          baseUrl: browserGrant.baseUrl,
        },
      })
      const close = vi.fn()
      vi.spyOn(await import('./journey-observer-runtime'), 'startJourneyObserver').mockResolvedValue({
        page: {} as import('playwright').Page,
        close,
      })
      const inspect = vi
        .spyOn(await import('./journey-observer'), 'inspectAnalysisPage')
        .mockResolvedValue(observed ? { controls: [], links: [], partial: false, issues: [] } : undefined)
      if (outcome === 'navigation')
        inspect
          .mockResolvedValueOnce({
            controls: [],
            links: ['/products', '/help', '/catalog/products', '/docs', '/logout', '/billing', '/products'],
            partial: false,
            issues: [],
          })
          .mockRejectedValueOnce(new Error('REDIRECT_BLOCKED'))
      if (outcome === 'sign-in') inspect.mockRejectedValueOnce(new Error('SIGN_IN_REQUIRED'))
      if (outcome === 'transient') inspect.mockRejectedValueOnce(new Error('OBSERVER_EFFECT_UNCERTAIN'))
      if (outcome === 'timeout') inspect.mockRejectedValue(new Error('OBSERVER_EFFECT_UNCERTAIN'))
      if (outcome === 'redirect') inspect.mockRejectedValue(new Error('REDIRECT_BLOCKED'))
      const requirement = {
        objective: 'A shopper can pay for an order.',
        context: 'Cards only.',
        environmentIds: [browserGrant.environmentId],
      }
      const created = await createQualityJourneyDraftAction(
        {
          idempotencyKey: randomUUID(),
          requirement,
          currentStep: 3,
          managedWorkerProvider: 'CHATGPT',
          managedWorkerModel: model,
        },
        entry.projectId,
      )
      expect(created).toMatchObject({ success: true })
      const draft = await f.client.qualityJourneyDraft.findFirstOrThrow({ where: { targetProjectId: entry.projectId } })
      const confirmation = {
        browserGrant,
        draftId: draft.id,
        expectedVersion: draft.version,
        expectedDraftHash: draft.draftHash,
        requirementHash: hashQualityJourneyRequirement(requirement),
      }
      await expect(confirmQualityJourneyDraftAction(confirmation, 'different-project')).resolves.toMatchObject({
        success: false,
      })
      const callsBeforeStale = transport.mock.calls.length
      await expect(
        confirmQualityJourneyDraftAction({ ...confirmation, expectedVersion: draft.version + 1 }, entry.projectId),
      ).resolves.toMatchObject({ success: false })
      expect(transport).toHaveBeenCalledTimes(callsBeforeStale)
      expect(posts).toEqual(['hi', 'hello'])
      const confirmed = await confirmQualityJourneyDraftAction(confirmation, entry.projectId)
      expect(confirmed).toMatchObject({ success: true })
      const journeyId = (confirmed.data as { journeyId: string }).journeyId
      expect(entry.after).toHaveLength(1)
      const dormant = await f.client.qualityJourney.findFirstOrThrow({
        where: { id: journeyId, targetProjectId: entry.projectId },
      })
      expect(dormant.managedChatGptAccountKey).toBe(entry.account)
      const input = { journeyId, targetProjectId: entry.projectId, expectedStateHash: dormant.stateHash }
      const callsBeforeConnectionFailure = transport.mock.calls.length
      entry.account = 'b'.repeat(64)
      await expect(confirmQualityJourneyDraftAction(confirmation, entry.projectId)).resolves.toMatchObject({
        success: false,
      })
      await expect(startAppManagedAnalysis(input, f.client)).rejects.toThrow(/originally used/)
      entry.account = 'a'.repeat(64)
      entry.token = undefined
      await expect(startAppManagedAnalysis(input, f.client)).rejects.toThrow(/originally used/)
      expect(transport).toHaveBeenCalledTimes(callsBeforeConnectionFailure)
      expect(await f.client.qualityJourneyWorkAttempt.count({ where: { workItem: { journeyId } } })).toBe(0)
      entry.token = 'one-fixture-connection'
      modelListed = false
      await expect(startAppManagedAnalysis(input, f.client)).rejects.toThrow(/selected model is unavailable/)
      expect(await f.client.qualityJourneyWorkAttempt.count({ where: { workItem: { journeyId } } })).toBe(0)
      expect(posts).toEqual(['hi', 'hello'])
      modelListed = true
      await entry.after.shift()?.()
      expect(sender.run).not.toHaveBeenCalled()
      const journey = await f.client.qualityJourney.findFirstOrThrow({
        where: { id: journeyId, targetProjectId: entry.projectId },
      })
      if (observed)
        expect(
          await f.client.projectConversation.findFirst({
            where: { targetProjectId: entry.projectId, title: 'Product catalogue coverage' },
          }),
        ).not.toBeNull()
      if (outcome === 'navigation') {
        expect(inspect.mock.calls.map(call => call[2]).slice(1)).toEqual([
          '/products',
          '/help',
          '/catalog/products',
          '/docs',
        ])
        const prompt = JSON.parse(String(transport.mock.calls.at(-1)?.[1]?.body)).input.at(-1).content
        expect(prompt).toContain('independently testable case')
        expect(prompt).toContain('CASE_VARIANT')
      }
      const tries =
        outcome === 'navigation'
          ? 5
          : outcome === 'transient'
            ? 2
            : outcome === 'redirect' || outcome === 'sign-in' || observed
              ? 1
              : 3
      expect(inspect).toHaveBeenCalledTimes(tries)
      expect(close).toHaveBeenCalledTimes(tries)
      const { getQualityJourneyStatusSnapshot } = await import('./quality-journey-query-service')
      const snapshot = await getQualityJourneyStatusSnapshot({ journeyId, targetProjectId: entry.projectId })
      expect(snapshot.browsedPages).toBe(outcome === 'navigation' ? 4 : observed ? 1 : undefined)
      expect(JSON.stringify(snapshot)).not.toContain(browserGrant.baseUrl)
      if (!observed) {
        expect(posts).toEqual(['hi', 'hello'])
        expect(journey.stage).toBe('ANALYSIS')
        const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
          where: { workItem: { journeyId } },
        })
        expect(JSON.parse(attempt.failureJson!)).toMatchObject({ stage: 'PAGE_EVIDENCE', nativeSendStarted: false })
        expect(snapshot.activity).toMatchObject({
          needsRecovery: true,
          browserIssue:
            outcome === 'sign-in'
              ? 'SIGN_IN_REQUIRED'
              : outcome === 'timeout'
                ? 'UNREACHABLE'
                : outcome === 'redirect'
                  ? 'REDIRECT_BLOCKED'
                  : 'INCOMPLETE',
        })
        if (tries === 3) expect(snapshot.activity?.phase?.retry).toBe(2)
        const recovery = await getAppManagedAnalysisCorrection(input, f.client)
        expect(recovery?.browserRetry).toBe(true)
        if (outcome === 'sign-in') {
          expect(recovery).toMatchObject({ signInRequired: true, stateHash: journey.stateHash })
          const { journeySignIn } = await import('./journey-sign-in')
          const coordinator = await import('./quality-journey-coordinator-session')
          const request = {
            journeyId,
            expectedStateHash: journey.stateHash,
            attemptId: attempt.id,
            failureHash: recovery!.failureHash,
            command: { type: 'read' as const },
          }
          expect(
            await journeySignIn(coordinator.trustedHumanCoordinatorSession, entry.projectId, request, f.client),
          ).toMatchObject({
            environment: 'Local',
            origin: new URL(browserGrant.baseUrl).origin,
          })
          await expect(
            journeySignIn(
              coordinator.trustedHumanCoordinatorSession,
              entry.projectId,
              { ...request, attemptId: 'old' },
              f.client,
            ),
          ).rejects.toThrow('STALE')
          const { signInForJourney } =
            await import('@/app/(base)/quality-journeys/quality-journey-analysis-recovery-actions')
          const opened = await signInForJourney({ ...request, command: { type: 'open' } })
          const id = opened.data?.session?.id
          expect(id).toBeTruthy()
          await expect(signInForJourney({ ...request, command: { type: 'approve', id } })).resolves.toMatchObject({
            data: { session: { id, ready: true } },
          })
        }
        const request = { ...input, ...recovery!, expectedStateHash: journey.stateHash }
        await expect(
          issueAppManagedAnalysisCorrection({ ...request, browserRetry: undefined }, f.client),
        ).rejects.toMatchObject({ code: 'CONFLICT' })
        let issuance = await issueAppManagedAnalysisCorrection(request, f.client)
        await expect(issueAppManagedAnalysisCorrection(request, f.client)).rejects.toMatchObject({ code: 'CONFLICT' })
        // A previous manual retry may itself have exhausted its automatic attempts.
        if (outcome === 'redirect') {
          inspect.mockRejectedValue(new Error('NO_PUBLIC_CONTROLS'))
          await expect(
            startAppManagedAnalysis({ ...input, expectedStateHash: issuance.expectedStateHash }, f.client),
          ).rejects.toMatchObject({ code: 'CONFLICT' })
          const stopped = await getQualityJourneyStatusSnapshot(input)
          expect(stopped.activity).toMatchObject({ browserIssue: 'NO_PUBLIC_CONTROLS', phase: { retry: 2 } })
          const next = await getAppManagedAnalysisCorrection(input, f.client)
          expect(next?.browserRetry).toBe(true)
          issuance = await issueAppManagedAnalysisCorrection(
            { ...input, ...next!, expectedStateHash: stopped.lifecycle.stateHash },
            f.client,
          )
        }
        expect(posts).toEqual(['hi', 'hello'])
        if (outcome === 'sign-in') {
          inspect.mockRejectedValueOnce(new Error('SIGN_IN_REQUIRED'))
        }
        inspect.mockResolvedValue({
          controls: [{ role: 'searchbox', region: 'header', enabled: true, name: 'Search posts' }],
          links: [],
          partial: true,
          issues: ['image', 'loading'],
        })
        await startAppManagedAnalysis({ ...input, expectedStateHash: issuance.expectedStateHash }, f.client)
        const { currentBrowserPreview } = await import('./analysis-browser-grant')
        expect(await currentBrowserPreview(f.client, input)).toMatchObject({
          pages: [
            { observed: true, partial: true, limitations: ['image', 'loading'], controls: [{ role: 'searchbox' }] },
          ],
        })
        const prompt = JSON.parse(String(transport.mock.calls.at(-1)?.[1]?.body)).input.at(-1).content
        expect(prompt).toContain('"partial":true')
        expect(prompt).toContain('"limitations":["image","loading"]')
        if (outcome === 'sign-in') {
          expect(inspect.mock.calls.at(-1)?.[5]?.readDocument).toBeTypeOf('function')
          expect(prompt).toContain('"access":"PROJECT_SESSION"')
          const { readJourneyAccess } = await import('./journey-sign-in')
          const { disconnectJourneySession } =
            await import('@/app/(base)/quality-journeys/quality-journey-analysis-recovery-actions')
          expect((await getQualityJourneyStatusSnapshot(input)).lifecycle.stage).toBe('ANALYSIS_REVIEW')
          const access = await readJourneyAccess(input, f.client)
          expect(access).toMatchObject({ environment: 'Local', origin: new URL(browserGrant.baseUrl).origin })
          const disconnect = { journeyId, id: access!.id }
          await expect(disconnectJourneySession({ ...disconnect, id: randomUUID() })).resolves.toEqual({
            success: false,
          })
          await expect(disconnectJourneySession({ ...disconnect, targetProjectId: 'other' })).resolves.toEqual({
            success: false,
          })
          await expect(disconnectJourneySession(disconnect)).resolves.toEqual({ success: true })
          expect(await readJourneyAccess(input, f.client)).toBeNull()
          await expect(disconnectJourneySession(disconnect)).resolves.toEqual({ success: false })
        }
        expect(inspect).toHaveBeenCalledTimes(tries + (outcome === 'redirect' ? 3 : outcome === 'sign-in' ? 1 : 0) + 1)
        expect(posts).toEqual(['hi', 'hello', 'analysis'])
        expect(await f.client.qualityJourneyWorkAttempt.findUnique({ where: { id: attempt.id } })).toMatchObject({
          status: 'FAILED',
          failureJson: attempt.failureJson,
        })
        expect(await getQualityJourneyStatusSnapshot(input)).toMatchObject({
          browsedPages: 1,
          lifecycle: { stage: 'ANALYSIS_REVIEW' },
        })
        return
      }
      expect(journey.stage).toBe('ANALYSIS_REVIEW')
      expect(await f.client.qualityJourneyAnalysisPublication.count({ where: { journeyId: journey.id } })).toBe(1)
      expect(posts).toEqual(['hi', 'hello', 'analysis'])
    },
  )
  it('finds the feature by its saved control name before asking for a URL and proposes the same page at approval', async () => {
    const f = await ready(undefined, 'real-ui-analysis', 'Check search')
    const { targetProjectId } = f.scope
    await f.client.environment.create({ data: { targetProjectId, name: 'Local', baseUrl: 'http://127.0.0.1:44112' } })
    const posts = await f.client.module.create({ data: { targetProjectId, name: 'Posts' } })
    const group = await f.client.locatorGroup.create({
      data: { targetProjectId, name: 'Explore', moduleId: posts.id, route: '/explore' },
    })
    await f.client.locator.create({
      data: { targetProjectId, locatorGroupId: group.id, name: 'Search posts', value: 'private-selector' },
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected page visit'))
    sender.run.mockImplementation(async (prompt: string) => output(prompt))
    await startAppManagedAnalysis(f.input, f.client)
    expect(fetch).not.toHaveBeenCalled()
    const prompt = sender.run.mock.calls[0]![0] as string
    expect(prompt).toContain('AWAITING_CHARTER_APPROVAL')
    expect(prompt).toContain('"candidatePaths":["/explore"]')
    expect(prompt).toContain('"environmentCount":1')
    expect(prompt).not.toContain('private-selector')
    expect(await getQualityJourneyAnalysisDiscoverySetup(f.scope, f.client)).toMatchObject({
      ready: true,
      suggestedTargetUrl: 'http://127.0.0.1:44112/explore',
    })
  })

  it('prefills the single checked page before falling back to the environment root', async () => {
    const f = await ready(undefined, 'real-ui-analysis', 'Check header search')
    const origin = 'http://127.0.0.1:44112'
    const environment = await f.client.environment.create({
      data: { targetProjectId: f.scope.targetProjectId, name: 'Local', baseUrl: origin },
    })
    vi.spyOn(await import('./analysis-browser-grant'), 'currentBrowserPreview').mockResolvedValue({
      pages: [],
      origin,
      recheck: true,
      environmentId: environment.id,
    })
    vi.spyOn(await import('./journey-design-preflight'), 'readCriteriaCheck').mockResolvedValue({
      pages: [origin + '/explore'],
      unsupported: [],
    })
    expect(await getQualityJourneyAnalysisDiscoverySetup(f.scope, f.client)).toMatchObject({
      ready: true,
      suggestedTargetUrl: origin + '/explore',
    })
  })

  it('prefills the page supplied in the answer without asking for the same URL at approval', async () => {
    const f = await ready(undefined, 'real-ui-analysis', 'Check search')
    await f.client.environment.create({
      data: { targetProjectId: f.scope.targetProjectId, name: 'Local', baseUrl: 'http://127.0.0.1:44112' },
    })
    sender.run.mockImplementation(async (prompt: string) =>
      output(prompt, true).replace('QUESTION-CURRENCY', 'target-page'),
    )
    await startAppManagedAnalysis(f.input, f.client)
    await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: 'answer-page',
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          ...f.scope,
          analysisRevisionId: 'real-analysis-revision',
          questionId: 'target-page',
          answerId: 'page-answer',
          answer: '/explore',
          actor: 'USER',
        },
      },
      f.client,
      trustedHumanCoordinatorSession,
    )
    expect(await getQualityJourneyAnalysisDiscoverySetup(f.scope, f.client)).toMatchObject({
      ready: true,
      suggestedTargetUrl: 'http://127.0.0.1:44112/explore',
    })
  })

  it('keeps page labels bounded for a saved pre-designer Journey without leaking form values or scripts', async () => {
    const f = await ready()
    await seedPreDesignerHistory(f.client, f.scope.journeyId)
    await f.client.environment.create({
      data: {
        id: 'analysis-page-env',
        name: 'Checkout',
        baseUrl: 'http://127.0.0.1:44081',
        targetProjectId: f.scope.targetProjectId,
      },
    })
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          '<h1>Card checkout</h1><label>Currency</label><input value="private-value"><script>private-script</script>',
          { headers: { 'Content-Type': 'text/html' } },
        ),
      )
    sender.run.mockImplementation(async (prompt: string) => output(prompt))
    await startAppManagedAnalysis(f.input, f.client)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ method: 'GET', redirect: 'manual', credentials: 'omit' }),
    )
    const prompt = sender.run.mock.calls[0]![0] as string
    expect(prompt).toContain('PRE-ANALYSIS PAGE EVIDENCE')
    expect(prompt).toContain('Card checkout')
    expect(prompt).toContain('Currency')
    expect(prompt).not.toContain('private-value')
    expect(prompt).not.toContain('private-script')
  })

  it('retains unanswered required questions without bypassing the publication prerequisite', async () => {
    const f = await ready()
    sender.run.mockImplementation(async (prompt: string) => output(prompt, true))
    await expect(startAppManagedAnalysis(f.input, f.client)).resolves.toMatchObject({ awaitingAnswers: true })
    expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS')
    expect(await f.client.qualityJourneyAnalysisPublication.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
    await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: 'answer-currency',
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          ...f.scope,
          analysisRevisionId: 'real-analysis-revision',
          questionId: 'QUESTION-CURRENCY',
          answerId: 'currency-answer',
          answer: 'USD only.',
          actor: 'USER',
        },
      },
      f.client,
      trustedHumanCoordinatorSession,
    )
    expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS')
    expect(await f.client.qualityJourneyAnalysisPublication.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('dispatches a new exact successor from saved answers and preserves no-replay boundaries', async () => {
    const f = await ready()
    sender.run.mockImplementation(async (prompt: string) => {
      const first = sender.run.mock.calls.length === 1
      const call = JSON.parse(output(prompt, first))
      if (first)
        Object.assign(call.arguments.charter.questions[0], {
          selectionMode: 'multiple',
          suggestedAnswers: ['USD', 'EUR', 'GBP'],
        })
      return JSON.stringify(call)
    })
    await startAppManagedAnalysis(f.input, f.client)
    expect(sender.run.mock.calls[0]![0]).toContain('selectionMode')
    await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: 'answer-for-successor',
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          ...f.scope,
          analysisRevisionId: 'real-analysis-revision',
          questionId: 'QUESTION-CURRENCY',
          answerId: 'successor-answer',
          answer: '• USD\n• GBP',
          actor: 'USER',
        },
      },
      f.client,
      trustedHumanCoordinatorSession,
    )
    const current = await getQualityJourney(f.scope, f.client)
    const input = { ...f.scope, expectedStateHash: current.journey.stateHash }
    await expect(startAppManagedAnalysis(input, f.client)).resolves.toEqual({
      analysisRevisionId: 'real-analysis-revision-2',
      awaitingAnswers: false,
    })
    expect(sender.run).toHaveBeenCalledTimes(2)
    const prompt = sender.run.mock.calls[1]![0] as string
    expect(prompt).toContain('REQUIREMENT_ANALYSIS_REVISION')
    expect(prompt).toContain('• USD\\n• GBP')
    expect(prompt).toContain('"selectionMode":"multiple"')
    expect(prompt).toContain('successor-answer')
    const revisions = await f.client.qualityJourneyAnalysisRevision.findMany({
      where: { journeyId: f.scope.journeyId },
      orderBy: { revision: 'asc' },
    })
    expect(revisions).toHaveLength(2)
    expect(revisions[1].predecessorRevisionId).toBe(revisions[0].id)
    expect(await f.client.qualityJourneyAnalysisAnswer.count({ where: { journeyId: f.scope.journeyId } })).toBe(1)
    expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS_REVIEW')
    await expect(startAppManagedAnalysis(input, f.client)).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(2)
  })

  it.each(['valid', 'historical IDs', 'final question'])(
    'enforces immediate answer lineage across three actual managed Q&A rounds (%s)',
    async mode => {
      const includeHistoricalIds = mode === 'historical IDs'
      const finalQuestion = mode === 'final question'
      const f = await ready()
      const submit = vi.spyOn(analysisService, 'submitExternalQualityJourneyAnalysisSuccessor')
      const prompts: Array<{
        answerResolution: unknown
        followup: { predecessor: { data: { resolvedQuestionAnswerIds: string[] } } }
      }> = []
      sender.run.mockImplementation(async (prompt: string) => {
        const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
        prompts.push(context)
        const call = JSON.parse(output(prompt, prompts.length < 3))
        if (prompts.length === 2)
          call.arguments.charter.questions = [
            {
              questionId: 'QUESTION-CONFIRMATION',
              prompt: 'Must confirmation include an order identifier?',
              rationale: 'The terminal success signal depends on it.',
              required: true,
            },
          ]
        if (prompts.length === 3) {
          if (finalQuestion)
            call.arguments.charter.questions = [
              {
                questionId: 'QUESTION-RECEIPT',
                prompt: 'Is a receipt required?',
                rationale: 'Check the final outcome.',
                required: true,
              },
            ]
          call.arguments.charter.charterId = 'real-analysis-charter-3'
          call.arguments.charter.analysisRevisionId = 'real-analysis-revision-3'
          call.arguments.charter.constraints = [
            'Cards only.',
            'USD only.',
            'Confirmation includes an order identifier.',
          ]
          call.arguments.charter.resolvedQuestionAnswerIds = includeHistoricalIds
            ? ['round-one-answer', 'round-two-answer']
            : ['round-two-answer']
        }
        if (prompts.length === 4) {
          expect(prompt).toContain('round-three-answer')
          call.arguments.charter.charterId = 'real-analysis-charter-4'
          call.arguments.charter.analysisRevisionId = 'real-analysis-revision-4'
          call.arguments.charter.constraints = [...context.followup.predecessor.data.constraints, 'Receipt required.']
        }
        return JSON.stringify(call)
      })
      await startAppManagedAnalysis(f.input, f.client)
      async function answer(revision: string, questionId: string, answerId: string, text: string) {
        await answerQualityJourneyAnalysisQuestion(
          {
            idempotencyKey: `record-${answerId}`,
            answer: {
              schemaVersion: 'appraise.quality-journey/v1',
              ...f.scope,
              analysisRevisionId: revision,
              questionId,
              answerId,
              answer: text,
              actor: 'USER',
            },
          },
          f.client,
          trustedHumanCoordinatorSession,
        )
      }
      async function next() {
        const current = await getQualityJourney(f.scope, f.client)
        return startAppManagedAnalysis({ ...f.scope, expectedStateHash: current.journey.stateHash }, f.client)
      }
      await answer('real-analysis-revision', 'QUESTION-CURRENCY', 'round-one-answer', 'USD only.')
      await expect(next()).resolves.toMatchObject({
        analysisRevisionId: 'real-analysis-revision-2',
        awaitingAnswers: true,
      })
      await answer(
        'real-analysis-revision-2',
        'QUESTION-CONFIRMATION',
        'round-two-answer',
        'Require the order identifier.',
      )
      if (includeHistoricalIds) {
        await expect(next()).rejects.toThrow('UNKNOWN')
        await expect(submit.mock.results.at(-1)!.value).rejects.toThrow('outside its immediate predecessor')
        expect(await f.client.qualityJourneyAnalysisRevision.count({ where: { journeyId: f.scope.journeyId } })).toBe(2)
      } else {
        await expect(next()).resolves.toEqual({
          analysisRevisionId: 'real-analysis-revision-3',
          awaitingAnswers: finalQuestion,
        })
        if (finalQuestion) {
          const state = async () => ({
            ...f.scope,
            expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash,
          })
          const unanswered = await state()
          expect(await continueAppManagedJourney(unanswered, f.client)).toEqual({ completed: [] })
          await answer('real-analysis-revision-3', 'QUESTION-RECEIPT', 'round-three-answer', 'Yes.')
          expect(await continueAppManagedJourney(unanswered, f.client)).toEqual({ completed: [] })
          expect(await continueAppManagedJourney(await state(), f.client)).toEqual({
            completed: ['REQUIREMENT_ANALYZER'],
          })
          expect(await continueAppManagedJourney(await state(), f.client)).toEqual({ completed: [] })
          expect(
            await f.client.qualityJourneyAnalysisPublication.count({ where: { journeyId: f.scope.journeyId } }),
          ).toBe(1)
        }
        const revisions = await getQualityJourneyAnalysis(f.scope, f.client)
        if (finalQuestion) {
          const revised = JSON.parse(revisions.revisions[3].artifact.artifactJson)
          expect(revised.resolvedQuestionAnswerIds).toEqual(['round-three-answer'])
          expect(revised.constraints).toContain('Receipt required.')
          expect(revisions.revisions[2].publication).toBeNull()
        }
        const last = JSON.parse(revisions.revisions[2].artifact.artifactJson)
        expect(last.resolvedQuestionAnswerIds).toEqual(['round-two-answer'])
        expect(last.constraints).toContain('USD only.')
        expect(revisions.revisions[2].predecessorRevisionId).toBe(revisions.revisions[1].id)
        expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS_REVIEW')
      }
      expect(prompts[2].answerResolution).toEqual({
        allowedResolvedQuestionAnswerIds: ['round-two-answer'],
        inheritedAnswerIdsNotEligibleForResolution: ['round-one-answer'],
      })
      expect(prompts[2].followup.predecessor.data.resolvedQuestionAnswerIds).toEqual(['round-one-answer'])
      expect(sender.run).toHaveBeenCalledTimes(finalQuestion ? 4 : 3)
    },
  )

  it('includes exact localized revision feedback in the next managed task', async () => {
    const f = await ready()
    sender.run.mockImplementation(async (prompt: string) => output(prompt))
    await startAppManagedAnalysis(f.input, f.client)
    const current = await getQualityJourney(f.scope, f.client)
    const revision = await f.client.qualityJourneyAnalysisRevision.findFirstOrThrow({
      where: { journeyId: f.scope.journeyId },
    })
    const publication = await f.client.qualityJourneyAnalysisPublication.findUniqueOrThrow({
      where: { analysisRevisionId: revision.id },
    })
    const feedback = formatAnalysisFeedback(
      { requirements: [], obligations: [{ obligationId: 'OBL-PAYMENT', statement: 'Card payment creates an order.' }] },
      '',
      { 'obligation:OBL-PAYMENT': 'Show a receipt number.' },
    )
    await requestQualityJourneyAnalysisRevision(
      {
        expectedReviewHash: publication.reviewHash,
        command: {
          schemaVersion: 'appraise.quality-journey/v1',
          ...f.scope,
          actor: 'USER',
          command: 'REQUEST_ANALYSIS_REVISION',
          commandId: 'localized-feedback',
          idempotencyKey: 'localized-feedback',
          expectedStateHash: current.journey.stateHash,
          inputArtifactRefs: [
            {
              kind: 'ANALYSIS_CHARTER_REVISION',
              artifactId: revision.artifactId,
              revisionId: revision.artifactRevisionId,
              contentHash: revision.contentHash,
            },
          ],
          payload: {
            reviewedRevisionId: revision.artifactRevisionId,
            reviewedHash: revision.contentHash,
            feedback,
          },
        },
      },
      f.client,
      trustedHumanCoordinatorSession,
    )
    const requested = await getQualityJourney(f.scope, f.client)
    await expect(
      startAppManagedAnalysis({ ...f.scope, expectedStateHash: requested.journey.stateHash }, f.client),
    ).resolves.toMatchObject({ analysisRevisionId: 'real-analysis-revision-2' })
    expect(sender.run.mock.calls[1]![0]).toContain('Show a receipt number.')
    const durable = await getQualityJourneyAnalysis(f.scope, f.connect())
    expect(toAnalysisRevisionView(durable.revisions[0]).criteriaFeedback).toEqual({
      'obligation:OBL-PAYMENT': 'Show a receipt number.',
    })
    expect(await f.client.qualityJourneyAnalysisRevision.count({ where: { journeyId: f.scope.journeyId } })).toBe(2)
  })

  it('keeps accepting requested changes after the third version of the criteria', async () => {
    const f = await ready()
    let round = 0
    sender.run.mockImplementation(async (prompt: string) => {
      round++
      const response = JSON.parse(output(prompt))
      Object.assign(response.arguments.charter, {
        charterId: 'charter-' + round,
        analysisRevisionId: 'revision-' + round,
      })
      return JSON.stringify(response)
    })
    await startAppManagedAnalysis(f.input, f.client)
    for (const version of [2, 3, 4, 5]) {
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyAnalysisRevision.findFirstOrThrow({
        where: { journeyId: f.scope.journeyId, artifactRevisionId: journey.activeRevisionIds.analysis },
        include: { publication: true },
      })
      const { artifactId, artifactRevisionId: revisionId, contentHash } = revision
      await requestQualityJourneyAnalysisRevision(
        {
          expectedReviewHash: revision.publication!.reviewHash,
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            ...f.scope,
            actor: 'USER',
            command: 'REQUEST_ANALYSIS_REVISION',
            commandId: 'change-' + version,
            idempotencyKey: 'change-' + version,
            expectedStateHash: journey.stateHash,
            inputArtifactRefs: [{ kind: 'ANALYSIS_CHARTER_REVISION', artifactId, revisionId, contentHash }],
            payload: { reviewedRevisionId: revisionId, reviewedHash: contentHash, feedback: 'Change ' + version },
          },
        },
        f.client,
        trustedHumanCoordinatorSession,
      )
      const requested = await getQualityJourney(f.scope, f.client)
      await expect(
        startAppManagedAnalysis({ ...f.scope, expectedStateHash: requested.journey.stateHash }, f.client),
      ).resolves.toMatchObject({ analysisRevisionId: 'revision-' + version })
    }
  })

  it('durably consumes failed native sends and blocks replay after reopening the same database', async () => {
    const f = await ready()
    sender.run.mockRejectedValue(new Error('native UNKNOWN'))
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItem: { journeyId: f.scope.journeyId } },
    })
    expect(attempt.dispatchAdapterId).toBe('APP_SERVER_LOCAL_V1_ANALYSIS')
    expect(attempt.dispatchStartedAt).not.toBeNull()
    expect(JSON.parse(attempt.failureJson!)).toMatchObject({ state: 'UNKNOWN' })
    const reopened = f.connect()
    await expect(startAppManagedAnalysis(f.input, reopened)).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(1)
    expect(await reopened.qualityJourneyAnalysisRevision.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
  })

  it('shows why ChatGPT refused the request without saving what OpenAI wrote', async () => {
    const { f, model } = await readyChatGpt()
    const secret = 'sk-private-key for tester@example.com'
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async url => {
        if (url === 'https://api.openai.com/v1/models') return Response.json({ data: [{ id: model }] })
        return Response.json(
          { error: { code: 'unsupported_parameter', param: 'stream_id', message: secret } },
          { status: 400 },
        )
      }),
    )
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const snapshot = await getQualityJourneyStatusSnapshot(f.scope)
    expect(snapshot.activity).toMatchObject({
      needsRecovery: true,
      providerFailure: expect.stringContaining('rejected a setting that Appraise sent: stream_id'),
      providerRetryHash: expect.any(String),
    })
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({ where: { workItem: f.scope } })
    expect(attempt.failureJson).not.toMatch(/sk-private|tester@/)
  })

  it('sends a refused ChatGPT request again only when the user asks, as often as OpenAI refuses it', async () => {
    const { f, model } = await readyChatGpt()
    let attemptId = ''
    for (let refusal = 0; refusal < 4; refusal++) {
      attemptId = await refuseThenRetry(f, 'REQUIREMENT_ANALYZER', () => continueAppManagedJourney(f.input, f.client))
      expect(await readJourneyRetry(f)).toBeUndefined()
    }
    const transport = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (String(url).endsWith('/models')) return Response.json({ data: [{ id: model }] })
      const text = output(JSON.parse(String(init?.body)).input[0].content)
      const event = {
        type: 'response.completed',
        response: {
          id: 'analysis-fixture',
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        },
      }
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    vi.stubGlobal('fetch', transport)
    // The retry waited for a worker for longer than its lease.
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: attemptId },
      data: { leaseExpiresAt: new Date(0) },
    })
    await continueAppManagedJourney(f.input, f.client)
    expect((await getQualityJourney(f.scope, f.client)).journey.stage).toBe('ANALYSIS_REVIEW')
    const attempts = await f.client.qualityJourneyWorkAttempt.findMany({ where: { workItem: f.scope } })
    expect(attempts.map(attempt => attempt.id)).toEqual([attemptId])
  })

  it('keeps an unconfirmed ChatGPT request and its worker instead of sending it twice', async () => {
    const { f, model } = await readyChatGpt()
    vi.stubGlobal(
      'fetch',
      chatGptTransport(model, () => new Response('Bad gateway', { status: 502 })),
    )
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    expect(await readJourneyRetry(f)).toBeUndefined()
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({ where: { workItem: f.scope } })
    expect(await f.client.qualityJourneyManagedWorkerSlot.count({ where: { attemptId: attempt.id } })).toBe(1)
    await expect(
      retryEndedRequest(
        { ...f.input, attemptId: attempt.id, failureHash: hashCanonical(JSON.parse(attempt.failureJson!)) },
        f.client,
      ),
    ).rejects.toThrow('outcome is unknown')
  })

  it('rejects invented output and concurrent requests without a second native send', async () => {
    const f = await ready()
    let release!: (value: string) => void
    sender.run.mockImplementation(
      () =>
        new Promise<string>(resolve => {
          release = resolve
        }),
    )
    const first = startAppManagedAnalysis(f.input, f.client)
    await vi.waitFor(() => expect(sender.run).toHaveBeenCalledTimes(1), dispatchWait)
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow()
    release('{"toolName":"quality_journey_approve","arguments":{}}')
    await expect(first).rejects.toThrow('UNKNOWN')
    expect(sender.run).toHaveBeenCalledTimes(1)
    expect(await f.client.qualityJourneyAnalysisRevision.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
  })

  it('checks target scope before consuming work', async () => {
    const f = await ready()
    await expect(
      startAppManagedAnalysis({ ...f.input, targetProjectId: 'another-project' }, f.client),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(sender.run).not.toHaveBeenCalled()
    expect(
      await f.client.qualityJourneyWorkAttempt.count({ where: { workItem: { journeyId: f.scope.journeyId } } }),
    ).toBe(0)
  })

  it('isolates an uncertain dispatch across clients and preserves the one-send fence', async () => {
    const f = await ready()
    const other = await ready(f, 'other-analysis')
    sender.run.mockRejectedValueOnce(new Error('native UNKNOWN')).mockImplementation(output)
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('UNKNOWN')
    const reopened = f.connect()
    await expect(startAppManagedAnalysis(f.input, reopened)).rejects.toThrow('reconciliation')
    await expect(startAppManagedAnalysis(other.input, reopened)).resolves.toMatchObject({ awaitingAnswers: false })
    expect(sender.run).toHaveBeenCalledTimes(2)
    expect(await reopened.qualityJourneyManagedWorkerSlot.count({ where: { attemptId: { not: null } } })).toBe(1)
    expect(await reopened.qualityJourneyManagedWorkerSlot.findFirst({ where: f.scope })).toMatchObject({
      attemptId: expect.any(String),
      setupExpiresAt: null,
    })
  })

  it('times out a hung sender, discards its late proposal and releases capacity only after it returns', async () => {
    const f = await ready()
    const pending = Promise.withResolvers<string>()
    const started = Promise.withResolvers<void>()
    vi.stubEnv('APPRAISE_JOURNEY_DEBUG', 'true')
    const trace = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    sender.run.mockImplementationOnce(() => {
      started.resolve()
      return pending.promise
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dispatch = startAppManagedAnalysis(f.input, f.client)
    // Wait for real SQLite setup without advancing fake time. Surface early dispatch errors directly.
    await Promise.race([started.promise, dispatch])
    expect(sender.run).toHaveBeenCalledOnce()
    const dispatched = expect(dispatch).rejects.toThrow('UNKNOWN')
    await vi.advanceTimersByTimeAsync(210_000)
    await dispatched
    const dispatchEvents = trace.mock.calls
      .map(([line]) => JSON.parse(line))
      .filter(row => row.event.startsWith('dispatch.'))
    expect(dispatchEvents.map(row => row.event)).toEqual(['dispatch.started', 'dispatch.pending', 'dispatch.timeout'])
    expect(new Set(dispatchEvents.map(row => row.attempt)).size).toBe(1)
    expect(sender.run.mock.calls[0]![2].signal.aborted).toBe(true)
    expect(await f.client.qualityJourneyManagedWorkerSlot.findFirst({ where: f.scope })).toMatchObject({
      attemptId: expect.any(String),
    })
    vi.useRealTimers()
    const cleanupWrite = vi.spyOn(f.client.qualityJourneyManagedWorkerSlot, 'updateMany').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('synthetic SQLite write conflict', {
        code: 'P2034',
        clientVersion: 'test',
      }),
    )
    pending.resolve(output(sender.run.mock.calls[0]![0]))
    await vi.waitFor(async () => {
      expect(await f.client.qualityJourneyManagedWorkerSlot.count({ where: f.scope })).toBe(0)
    }, dispatchWait)
    expect(cleanupWrite).toHaveBeenCalledTimes(2)
    expect(await f.client.qualityJourneyAnalysisRevision.count({ where: f.scope })).toBe(0)
    await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow('reconciliation')
    expect(sender.run).toHaveBeenCalledOnce()
  })

  it('leaves an earlier pre-pool reconciliation hold scoped to its owning Journey', async () => {
    const first = await ready()
    const second = await ready(first, 'older-hold-sibling')
    const original = await first.client.qualityJourneyWorkAttempt.findUniqueOrThrow({
      where: { id: first.binding.attemptId },
    })
    await first.client.qualityJourneyWorkAttempt.update({
      where: { id: original.id },
      data: { status: 'EXPIRED', dispatchReservedAt: new Date(), dispatchStartedAt: new Date() },
    })
    sender.run.mockImplementation(output)
    const older = await first.client.qualityJourney.findUniqueOrThrow({ where: { id: first.binding.journeyId } })
    await expect(
      startAppManagedAnalysis({ ...first.binding, expectedStateHash: older.stateHash }, first.client),
    ).rejects.toThrow('reconciliation')
    await expect(startAppManagedAnalysis(second.input, first.connect())).resolves.toMatchObject({
      awaitingAnswers: false,
    })
    expect(sender.run).toHaveBeenCalledOnce()
    expect(await first.client.qualityJourneyWorkAttempt.findUnique({ where: { id: original.id } })).toMatchObject({
      status: 'EXPIRED',
      dispatchStartedAt: expect.any(Date),
      managedWorkerPoolDispatch: false,
    })
  })

  it('dispatches three independent Journeys and leaves the fourth eligible until a worker is released', async () => {
    const first = await ready()
    const second = await ready(first, 'second-pool-journey')
    const third = await ready(first, 'third-pool-journey')
    const fourth = await ready(first, 'fourth-pool-journey')
    const pending: (() => void)[] = []
    sender.run.mockImplementation(
      (prompt: string) =>
        new Promise<string>(resolve => {
          pending.push(() => resolve(output(prompt)))
        }),
    )
    const starts: Promise<unknown>[] = []
    try {
      for (const entry of [first, second, third]) {
        const start = startAppManagedAnalysis(entry.input, first.connect())
        // Observe any early rejection without leaving the synthetic sender unresolved.
        void start.catch(() => undefined)
        starts.push(start)
        await vi.waitFor(() => expect(pending).toHaveLength(starts.length), dispatchWait)
      }
      await expect(startAppManagedAnalysis(first.input, first.connect())).rejects.toThrow('already has')
      await expect(startAppManagedAnalysis(fourth.input, first.connect())).rejects.toThrow('workers are busy')
      await expect(continueAppManagedJourney(fourth.input, first.connect())).resolves.toMatchObject({
        waitingForWorker: true,
      })
      expect(await first.client.qualityJourneyManagedWorkerWait.count({ where: fourth.scope })).toBe(1)
      expect(await first.client.qualityJourneyWorkAttempt.count({ where: { workItem: fourth.scope } })).toBe(0)
      expect(await first.client.qualityJourneyManagedWorkerSlot.count({ where: { attemptId: { not: null } } })).toBe(3)

      pending[0]!()
      await starts[0]
      await drainAppManagedWorkerQueue(first.connect())
      await vi.waitFor(() => expect(pending).toHaveLength(4), dispatchWait)
      expect(await first.client.qualityJourneyManagedWorkerSlot.count({ where: { attemptId: { not: null } } })).toBe(3)
    } finally {
      for (const release of pending) release()
      await Promise.allSettled(starts)
    }
    await vi.waitFor(async () => {
      expect(await first.client.qualityJourneyManagedWorkerWait.count({ where: fourth.scope })).toBe(0)
    }, dispatchWait)
    expect(sender.run).toHaveBeenCalledTimes(4)
    expect(await first.client.qualityJourneyManagedWorkerSlot.count({ where: { reservationId: { not: null } } })).toBe(
      0,
    )
  })

  it('enforces both capacity and unique Journey ownership at racing SQLite connections', async () => {
    const first = await ready()
    const others = [
      await ready(first, 'allocation-race-second'),
      await ready(first, 'allocation-race-third'),
      await ready(first, 'allocation-race-fourth'),
    ]
    const finish = Promise.withResolvers<void>()
    const allocated: string[] = []
    const rejected: unknown[] = []
    const attempts = [first, ...others, first].map(entry => {
      const disposition = Promise.withResolvers<void>()
      const done = withAppManagedWorker(entry.input, first.connect(), async () => {
        allocated.push(entry.scope.journeyId)
        disposition.resolve()
        await finish.promise
      }).catch(error => {
        rejected.push(error)
        disposition.resolve()
      })
      return { disposition: disposition.promise, done }
    })
    try {
      await Promise.all(attempts.map(attempt => attempt.disposition))
      expect(allocated).toHaveLength(3)
      expect(rejected).toHaveLength(2)
      expect(new Set(allocated).size).toBe(3)
      expect(rejected.every(error => error instanceof ServiceError && error.code === 'CONFLICT')).toBe(true)
      expect(rejected.filter(error => error instanceof AppManagedWorkerCapacityError)).toHaveLength(1)
      expect(rejected).toContainEqual(
        expect.objectContaining({ message: 'This Journey already has a managed worker or requires reconciliation.' }),
      )
    } finally {
      finish.resolve()
      await Promise.all(attempts.map(attempt => attempt.done))
    }
    expect(await first.client.qualityJourneyManagedWorkerSlot.count({ where: { reservationId: { not: null } } })).toBe(
      0,
    )
  })

  it('blocks a competing stage review before consuming a Journey dispatch', async () => {
    const f = await ready()
    const active = reserveAgentTurn({
      kind: 'stage-review',
      project: f.input.targetProjectId,
      conversation: f.input.journeyId,
      generation: 'stage',
    })
    try {
      await expect(startAppManagedAnalysis(f.input, f.client)).rejects.toThrow()
      expect(sender.run).not.toHaveBeenCalled()
      expect(
        await f.client.qualityJourneyWorkAttempt.count({
          where: { dispatchReservedAt: { not: null } },
        }),
      ).toBe(0)
      expect(await f.client.qualityJourneyManagedWorkerSlot.count({ where: { journeyId: f.input.journeyId } })).toBe(0)
    } finally {
      active.release()
    }
  })

  it('reclaims an expired setup and fences its stale reservation from arming or clearing the new slot', async () => {
    const f = await ready()
    const originalReady = Promise.withResolvers<void>()
    const verifyExpired = Promise.withResolvers<void>()
    const original = withAppManagedWorker(f.input, f.client, async worker => {
      originalReady.resolve()
      await verifyExpired.promise
      await expect(f.client.$transaction(tx => worker.assertSetup(tx))).rejects.toThrow('no longer current')
    })
    try {
      await originalReady.promise
      await f.client.qualityJourneyManagedWorkerSlot.updateMany({
        where: f.scope,
        data: { setupExpiresAt: new Date(0) },
      })
      await withAppManagedWorker(f.input, f.connect(), async replacement => {
        verifyExpired.resolve()
        await original
        await expect(f.client.$transaction(tx => replacement.assertSetup(tx))).resolves.toBeUndefined()
        expect(await f.client.qualityJourneyManagedWorkerSlot.count({ where: f.scope })).toBe(1)
      })
    } finally {
      verifyExpired.resolve()
      await original
    }
    expect(await f.client.qualityJourneyManagedWorkerSlot.count({ where: f.scope })).toBe(0)
  })

  it('retains the original private caller credential across a database reconnect and separates session scope', async () => {
    const f = await ready()
    const scope = {
      journeyId: f.scope.journeyId,
      targetProjectId: f.scope.targetProjectId,
      coordinatorSessionId: 'session-original',
      coordinatorGeneration: 1,
    }
    const original = await appManagedAnalysisCredential(scope, f.client)
    expect(await appManagedAnalysisCredential(scope, f.connect())).toBe(original)
    expect(await appManagedAnalysisCredential({ ...scope, coordinatorGeneration: 2 }, f.client)).not.toBe(original)
  })
})
