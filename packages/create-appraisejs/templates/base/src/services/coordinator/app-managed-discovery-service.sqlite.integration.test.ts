import { once } from 'node:events'
import { seedHistoricalJourney } from '@/test/historical-journey-fixture'
import { seedPreDesignerHistory } from '@/test/migrated-test-database'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { normalizeDiscoveryAuthTransitPolicyJson } from '@/lib/quality-journey/discovery-auth-transit-policy'
import {
  captureAppManagedAnonymousDiscovery,
  getAppManagedAnonymousDiscoveryCaptureStatus,
  readAppManagedAnonymousDiscoveryCapture,
} from './app-managed-discovery-capture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProviderFixture } from '@/test/quality-journey-provider-fixture'
import { getQualityJourney, submitDurableQualityJourneyCommand } from './quality-journey-service'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'
import { startAppManagedAnalysis } from './app-managed-analysis-service'
import { startAppManagedDiscovery } from './app-managed-discovery-service'
import { getManagedScoutEvidenceReview, sealManagedScoutEvidenceReview } from './app-managed-discovery-evidence'
import { managedScoutSnapshotId } from '@/lib/quality-journey/managed-scout-snapshot'
import {
  retryAppManagedInspection,
  retryResourceSelection,
  requestAppManagedScoutCorrection,
  requestAppManagedExplorerCorrection,
  createAppManagedDiscoveryCorrection,
} from './app-managed-discovery-correction'
import { decideQualityJourneyAnalysis } from './quality-journey-analysis-service'
import {
  captureQualityJourneyDiscoveryBrowserReceipt,
  closeQualityJourneyDiscoveryBrowserSession,
  startQualityJourneyDiscoveryBrowserSession,
  type DiscoveryBrowserRuntime,
} from './quality-journey-discovery-browser-service'
const plan = vi.hoisted(() => ({ account: 'a'.repeat(64), token: 'fixture-only' }))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => true,
  chatGptConnection: {
    readLookupProfile: async () => (plan.token ? { key: plan.account } : undefined),
    readLookupAccessToken: async (key: string) => (key === plan.account ? plan.token : undefined),
  },
}))

const sender = vi.hoisted(() => ({ run: vi.fn(), verify: vi.fn(), claudeRun: vi.fn(), claudeBind: vi.fn() }))
vi.mock('@/lib/quality-journey/codex-app-server/managed-analysis-sender', () => ({
  runManagedAnalysis: sender.run,
  observeManagedAnalysisCleanup: () => ({ state: 'UNKNOWN' }),
  verifyManagedAnalysisExecutable: sender.verify,
  inspectManagedCodexPrerequisites: async () => {
    await sender.verify()
    return { usableForDispatch: true, state: 'candidate' }
  },
  classifyManagedAnalysisFailure: () => 'Native send UNKNOWN',
}))
vi.mock(import('@/services/provider-connection/claude-code-journey-sender'), async importOriginal => ({
  ...(await importOriginal()),
  bindClaudeCodeJourneySender: sender.claudeBind,
}))
const fixtures: Awaited<ReturnType<typeof createProviderFixture>>[] = []
beforeEach(() => {
  sender.run.mockReset()
  sender.verify.mockReset().mockResolvedValue(undefined)
  sender.claudeRun.mockReset()
  sender.claudeBind.mockReset().mockImplementation(async () => ({
    identity: {
      executableSha256: 'a'.repeat(64),
      accountFingerprint: 'b'.repeat(64),
      protocol: 'claude-code-print/v1',
    },
    run: sender.claudeRun,
  }))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  plan.account = 'a'.repeat(64)
  plan.token = 'fixture-only'
  await Promise.all(fixtures.splice(0).map(f => f.cleanup()))
})
async function ready(history: 'existing' | 'new') {
  const f = await createProviderFixture()
  fixtures.push(f)
  const key = 'real-ui-analysis'
  // Historical Journey predating browser permission at Start.
  const created = await seedHistoricalJourney(
    {
      hostingMode: 'APP_SERVER_LOCAL_V1',
      targetProjectId: f.scope.targetProjectId,
      idempotencyKey: key,
      requirement: { objective: 'A shopper can pay for an order.', context: 'Cards only.' },
    },
    f.client,
  )
  const scope = { journeyId: created.journey.journeyId, targetProjectId: f.scope.targetProjectId }
  if (history === 'existing') await seedPreDesignerHistory(f.client, scope.journeyId)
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

function output(prompt: string, requiredQuestion = false) {
  const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
  return JSON.stringify({
    toolName: 'quality_journey_analysis_submit',
    arguments: {
      idempotencyKey: context.submissionIdempotencyKey,
      charter: {
        charterId: 'real-analysis-charter',
        analysisRevisionId: 'real-analysis-revision',
        cycleId: context.cycleId,
        requirementRevisionId: context.requirementRevisionId,
        objectives: ['A shopper can pay for an order.'],
        scope: { included: ['Card checkout'], excluded: ['Cash payments'] },
        actors: ['Shopper'],
        requirements: [
          {
            requirementId: 'REQ-PAYMENT',
            statement: 'A shopper pays by card.',
            sourceRefs: ['intake.objective', 'intake.context'],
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
        resolvedQuestionAnswerIds: [],
      },
    },
  })
}

async function discoveryReady(
  authPolicy: string | null = null,
  additionalRoutes: string[] = [],
  history: 'existing' | 'new' = 'existing',
  origin = 'http://127.0.0.1:44081',
  search: boolean | 'post' | 'discover' = false,
  control?: string,
) {
  const f = await ready(history)
  await f.client.environment.create({
    data: {
      id: 'discovery-env',
      name: 'Disposable',
      baseUrl: origin,
      discoveryAuthTransitPolicyJson: normalizeDiscoveryAuthTransitPolicyJson(authPolicy, origin),
      targetProjectId: f.scope.targetProjectId,
    },
  })
  await f.client.module.create({
    data: { id: 'discovery-module', name: 'Checkout', targetProjectId: f.scope.targetProjectId },
  })
  await f.client.locatorGroup.create({
    data: {
      id: 'discovery-locators',
      name: 'Checkout',
      route: '/checkout',
      moduleId: 'discovery-module',
      targetProjectId: f.scope.targetProjectId,
    },
  })
  for (const [index, route] of additionalRoutes.entries()) {
    await f.client.locatorGroup.create({
      data: {
        id: `discovery-locators-${index}`,
        name: route,
        route,
        moduleId: 'discovery-module',
        targetProjectId: f.scope.targetProjectId,
      },
    })
  }
  sender.run.mockImplementation(async (prompt: string) => {
    const raw = output(prompt)
    if (history !== 'new') return raw
    // Inspection-only test journeys must actually ask for a visibility check.
    const response = JSON.parse(raw)
    const charter = response.arguments.charter
    charter.objectives = charter.acceptanceSignals = ['Card checkout is visible.']
    charter.requirements[0].statement = charter.obligations[0].statement = charter.objectives[0]
    if (search) {
      charter.scope = {
        included: ['Test Search posts on the starting page.'],
        excluded: ['Explore and other header actions.'],
      }
      charter.requirements[0].statement = charter.obligations[0].statement =
        'Search posts using the header and press Enter.'
      charter.objectives = charter.acceptanceSignals = [
        'Matching posts appear.',
        'A no-match message appears.',
        'The query remains visible.',
      ]
    }
    charter.obligations[0].acceptanceSignals = charter.acceptanceSignals
    if (search) {
      const { searchCases, exampleKind } = await import('@/lib/quality-journey/behavior-cases')
      if (search === 'post') charter.acceptanceSignals[1] = 'No results found appears.'
      charter.obligations = searchCases.map((searchCase, i) => ({
        ...charter.obligations[0],
        obligationId: 'case-' + i,
        searchCase,
        caseType: i === 0 ? 'CORE' : 'BOUNDARY',
        statement: 'Search posts using ' + searchCase,
        acceptanceSignals: [
          charter.acceptanceSignals[exampleKind(searchCase) === 'match' ? 0 : 1],
          charter.acceptanceSignals[2],
        ],
      }))
      if (search === true)
        charter.obligations[0].statement = 'Use the fixed literal search term provided by the reviewer.'
      if (search === 'post' || search === 'discover') {
        charter.obligations[0].statement =
          'Enter the first visible post title from the home page in Search posts and run the search.'
        charter.obligations.push({
          ...charter.obligations[0],
          obligationId: 'body',
          searchCase: undefined,
          statement: 'Enter a distinctive word from the first visible post’s body on the home page and run the search.',
        })
      }
    }
    if (control) {
      charter.requirements[0].statement = 'Browse the catalog'
      charter.obligations[0].statement = 'Click “' + control + (control === 'Newest' ? '”.' : '” in the main area.')
      charter.objectives =
        charter.acceptanceSignals =
        charter.obligations[0].acceptanceSignals =
          ['“New catalog” appears.']
      charter.scope = { included: ['Browse the catalog.'], excluded: [] }
    }
    return JSON.stringify(response)
  })
  await startAppManagedAnalysis(f.input, f.client)
  const analysis = await f.client.qualityJourneyAnalysisRevision.findFirstOrThrow({
    where: { journeyId: f.scope.journeyId },
  })
  await decideQualityJourneyAnalysis(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      ...f.scope,
      actor: 'USER',
      command: 'DECIDE_ANALYSIS',
      commandId: 'approve-analysis',
      idempotencyKey: 'approve-analysis',
      expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash,
      inputArtifactRefs: [
        {
          kind: 'ANALYSIS_CHARTER_REVISION',
          artifactId: analysis.artifactId,
          revisionId: analysis.artifactRevisionId,
          contentHash: analysis.contentHash,
        },
      ],
      payload: { revisionId: analysis.id, contentHash: analysis.contentHash, decision: 'APPROVED' },
    },
    f.client,
    trustedHumanCoordinatorSession,
  )
  sender.run.mockReset()
  const discovery = await f.client.qualityJourneyDiscoveryRevision.findFirstOrThrow({
    where: { journeyId: f.scope.journeyId },
  })
  return {
    ...f,
    discovery,
    input: { ...f.scope, expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash },
  }
}
function discoveryOutput(prompt: string) {
  const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
  if (context.role === 'SCOUT') return JSON.stringify({ factIndexes: [0] })
  const destinationResourceIndex = context.resources.findIndex(
    (resource: { id: string }) => resource.id === 'module:discovery-module',
  )
  return JSON.stringify({
    destinationResourceIndex,
    classifications: [
      {
        resourceIndex: destinationResourceIndex,
        requirementIndex: 0,
        classification: 'COMPATIBLE',
        rationale: 'Use the frozen checkout module.',
      },
    ],
    missing: [],
  })
}
/** Canonical capture/admission coverage without native browser or provider effects. */
type CaptureContext = Awaited<ReturnType<Awaited<ReturnType<DiscoveryBrowserRuntime['launch']>>['newContext']>>
type CaptureRouteHandler = Parameters<CaptureContext['route']>[1]

function captureRuntime(
  passwordInput = false,
  onLaunch = () => undefined,
  responseStatus = 200,
): DiscoveryBrowserRuntime {
  let url = 'about:blank'
  const frame = { url: () => url }
  return {
    async launch() {
      onLaunch()
      return {
        on() {},
        isConnected: () => true,
        async close() {},
        async newContext() {
          let handleRoute: CaptureRouteHandler
          return {
            on() {},
            async close() {},
            async route(_pattern, handler) {
              handleRoute = handler
            },
            async routeWebSocket() {},
            async newPage() {
              let onNavigation: (value: unknown) => void
              return {
                on(event, listener) {
                  if (event === 'framenavigated') onNavigation = listener
                },
                isClosed: () => false,
                async close() {},
                url: frame.url,
                title: async () => 'Private title must never enter the worker prompt',
                captureControlPresence: async () => ({
                  documentIdentity: 'fixture-document',
                  presence: { emailInput: false, passwordInput, submitControl: false, heading: true },
                }),
                assertCaptureDocument: async () => undefined,
                mainFrame: () => frame,
                async goto(next) {
                  await handleRoute({
                    request: () => ({
                      url: () => next,
                      method: () => 'GET',
                      isNavigationRequest: () => true,
                      resourceType: () => 'document',
                      frame: () => frame,
                    }),
                    abort: async () => {
                      throw new Error('Fixture document was not admitted.')
                    },
                    continue: async () => {
                      throw new Error('Fixture document skipped response admission.')
                    },
                    fetch: async () => ({ headers: () => ({}), status: () => responseStatus }),
                    fulfill: async () => {
                      url = next
                      onNavigation(frame)
                    },
                  })
                },
              }
            },
          }
        },
      }
    },
  }
}
async function openCapture(
  f: Awaited<ReturnType<typeof discoveryReady>>,
  snapshotId: string,
  routeId: string,
  managedManual: boolean,
) {
  const scope = { ...f.scope, discoveryRevisionId: f.discovery.id }
  const session = await startQualityJourneyDiscoveryBrowserSession(
    {
      ...scope,
      workItemId: f.discovery.scoutWorkItemId,
      environmentId: 'discovery-env',
      routeId,
      accessMode: 'ANONYMOUS',
    },
    f.client,
    captureRuntime(),
  )
  const input = { ...scope, sessionId: session.id }
  const close = () => closeQualityJourneyDiscoveryBrowserSession(input)
  try {
    const capture = await captureQualityJourneyDiscoveryBrowserReceipt(
      { ...input, snapshotId },
      f.client,
      managedManual ? { managedManual: true } : undefined,
    )
    return { ...capture, close }
  } catch (error) {
    await close()
    throw error
  }
}
async function capture(f: Awaited<ReturnType<typeof discoveryReady>>, snapshotId = 'captured-checkout') {
  const captured = await openCapture(f, snapshotId, '/checkout', false)
  await captured.close()
  return captured
}
describe('app-managed Discovery dispatch', () => {
  it('uses Claude for Scout and Resource Explorer without verifying Codex', async () => {
    const f = await discoveryReady()
    await capture(f)
    sender.verify.mockClear()
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CLAUDE_CODE' },
    })
    vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
    sender.claudeRun.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).resolves.toMatchObject({
      accepted: true,
    })
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).resolves.toMatchObject({
      accepted: true,
    })
    const explorer = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: f.discovery.resourceWorkItemId },
    })
    const scout = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: f.discovery.scoutWorkItemId },
    })
    for (const attempt of [explorer, scout])
      expect(JSON.parse(attempt.managedDispatchIdentityJson!)).toMatchObject({ provider: 'CLAUDE_CODE' })
    expect(sender.claudeRun).toHaveBeenCalledTimes(2)
    expect(sender.verify).not.toHaveBeenCalled()
    expect(sender.run).not.toHaveBeenCalled()
  })

  it('supports automatic anonymous capture for Claude when enabled', async () => {
    const f = await discoveryReady()
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CLAUDE_CODE' },
    })
    vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
    expect(await getAppManagedAnonymousDiscoveryCaptureStatus(f.input, f.client)).toBe('READY')
    const launch = vi.fn()
    await expect(
      captureAppManagedAnonymousDiscovery(f.input, f.client, captureRuntime(false, launch)),
    ).resolves.toMatchObject({
      receipt: { accessMode: 'ANONYMOUS', accessOutcome: 'ACTIVE' },
    })
    expect(launch).toHaveBeenCalledOnce()
    expect(sender.run).not.toHaveBeenCalled() // Capture never calls a model.
  })

  it('requires Claude enablement for automatic capture', async () => {
    const f = await discoveryReady()
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CLAUDE_CODE' },
    })
    vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'false')
    expect(await getAppManagedAnonymousDiscoveryCaptureStatus(f.input, f.client)).toBe('MANUAL_REQUIRED')
    await expect(captureAppManagedAnonymousDiscovery(f.input, f.client, captureRuntime())).rejects.toThrow(
      'not been enabled',
    )
  })

  it('automatically captures only the exact anonymous scope once and closes its canonical browser before Scout dispatch', async () => {
    const f = await discoveryReady()
    const launch = vi.fn()
    expect((await f.client.$transaction(tx => readAppManagedAnonymousDiscoveryCapture(f.input, tx))).status).toBe(
      'READY',
    )
    const captured = await captureAppManagedAnonymousDiscovery(f.input, f.client, captureRuntime(true, launch))
    expect(captured.receipt).toMatchObject({
      accessMode: 'ANONYMOUS',
      accessOutcome: 'ACTIVE',
      routeId: '/checkout',
      environmentId: 'discovery-env',
    })
    expect(captured.receipt.observationFacts).toEqual(expect.arrayContaining([expect.stringMatching(/password/i)]))
    expect(await f.client.qualityJourneyOwnedBrowser.findMany({ where: { journeyId: f.scope.journeyId } })).toEqual([
      expect.objectContaining({ status: 'STOP_OBSERVED' }),
    ])
    expect((await f.client.$transaction(tx => readAppManagedAnonymousDiscoveryCapture(f.input, tx))).status).toBe(
      'EVIDENCE_AVAILABLE',
    )
    await expect(
      captureAppManagedAnonymousDiscovery(f.input, f.connect(), captureRuntime(false, launch)),
    ).rejects.toThrow('unavailable')
    expect(launch).toHaveBeenCalledTimes(1)
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).resolves.toMatchObject({
      accepted: true,
    })
  })
  it('keeps in-flight automatic inspection distinct from recovery and blocks a concurrent wake', async () => {
    const f = await discoveryReady()
    let release!: () => void
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    const base = captureRuntime()
    const launch = vi.fn(async () => {
      await waiting
      return base.launch()
    })
    const first = captureAppManagedAnonymousDiscovery(f.input, f.client, { ...base, launch })
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect((await f.client.$transaction(tx => readAppManagedAnonymousDiscoveryCapture(f.input, tx))).status).toBe(
      'INSPECTING',
    )
    await expect(captureAppManagedAnonymousDiscovery(f.input, f.client, base)).rejects.toThrow('unavailable')
    release()
    await first
    expect(launch).toHaveBeenCalledTimes(1)
  })
  it('keeps a captured receipt parked when automatic browser cleanup is UNKNOWN', async () => {
    const f = await discoveryReady()
    const base = captureRuntime()
    const runtime = {
      ...base,
      async launch() {
        const browser = await base.launch()
        return {
          ...browser,
          async close() {
            throw new Error('unconfirmed close')
          },
        }
      },
    }
    await expect(captureAppManagedAnonymousDiscovery(f.input, f.client, runtime)).rejects.toThrow('cleanup')
    expect(
      await f.client.qualityJourneyArtifact.count({
        where: { journeyId: f.scope.journeyId, kind: 'DISCOVERY_BROWSER_RECEIPT' },
      }),
    ).toBe(1)
    expect((await f.client.$transaction(tx => readAppManagedAnonymousDiscoveryCapture(f.input, tx))).status).toBe(
      'RECOVERY_REQUIRED',
    )
    await expect(captureAppManagedAnonymousDiscovery(f.input, f.connect(), captureRuntime())).rejects.toThrow(
      'unavailable',
    )
    expect(sender.run).not.toHaveBeenCalled()
  })
  it('requires human access for an explicitly configured sign-in policy before opening an anonymous browser', async () => {
    const policy = JSON.stringify({
      schemaVersion: 'appraise.discovery-auth-transit/v1',
      flows: [
        {
          flowId: 'login',
          rules: [
            {
              documentOrigin: '$TARGET',
              destinationOrigin: 'https://idp.example.test',
              path: { match: 'EXACT', value: '/authorize' },
              methods: ['GET'],
              requestKinds: ['DOCUMENT'],
            },
          ],
          returns: [{ fromOrigin: 'https://idp.example.test', targetPath: '/checkout', methods: ['GET'] }],
        },
      ],
    })
    const f = await discoveryReady(policy)
    const launch = vi.fn()
    expect((await f.client.$transaction(tx => readAppManagedAnonymousDiscoveryCapture(f.input, tx))).status).toBe(
      'MANUAL_REQUIRED',
    )
    await expect(captureAppManagedAnonymousDiscovery(f.input, f.client, captureRuntime(false, launch))).rejects.toThrow(
      'unavailable',
    )
    expect(launch).not.toHaveBeenCalled()
    expect(sender.run).not.toHaveBeenCalled()
    expect(await f.client.qualityJourneyOwnedBrowser.count({ where: { journeyId: f.scope.journeyId } })).toBe(0)
  })
  it('does not persist an HTTP 401 document or automatically replay its closed attempt', async () => {
    const f = await discoveryReady()
    const launch = vi.fn()
    await expect(
      captureAppManagedAnonymousDiscovery(f.input, f.client, captureRuntime(true, launch, 401)),
    ).rejects.toThrow('human inspection or sign-in')
    expect(
      await f.client.qualityJourneyArtifact.count({
        where: { journeyId: f.scope.journeyId, kind: 'DISCOVERY_BROWSER_RECEIPT' },
      }),
    ).toBe(0)
    expect((await f.client.$transaction(tx => readAppManagedAnonymousDiscoveryCapture(f.input, tx))).status).toBe(
      'MANUAL_REQUIRED',
    )
    await expect(
      captureAppManagedAnonymousDiscovery(f.input, f.connect(), captureRuntime(false, launch)),
    ).rejects.toThrow('unavailable')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(sender.run).not.toHaveBeenCalled()
  })
  it('injects upstream evidence and contiguous ranks for resource index choices', async () => {
    const f = await discoveryReady()
    sender.run.mockImplementation(async (prompt: string) => {
      const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
      const call = JSON.parse(discoveryOutput(prompt))
      const operationIndex = context.resources.findIndex((resource: { kind: string }) => resource.kind === 'OPERATION')
      call.classifications.unshift({
        resourceIndex: operationIndex,
        requirementIndex: 0,
        classification: 'COMPATIBLE',
        rationale: 'The operation is reusable.',
      })
      call.missing = [{ requirementIndex: 0, rationale: 'Unavailable payment mapping.' }]
      return JSON.stringify(call)
    })
    await startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)
    const revision = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    const bundle = JSON.parse(revision.resourceResolutionJson!)
    expect(bundle.reusable.map((entry: { rank: number }) => entry.rank)).toEqual([1, 2])
    expect(bundle.reusable.map((entry: { resourceKind: string }) => entry.resourceKind)).toEqual([
      'OPERATION',
      'MODULE',
    ])
    const receipts = bundle.inputArtifacts.map((ref: { artifactId: string }) => ref.artifactId).sort()
    for (const entry of [...bundle.reusable, ...bundle.missing]) expect(entry.evidenceReceiptIds).toEqual(receipts)
  })
  it('waits for canonical browser evidence without consuming a Scout attempt', async () => {
    const f = await discoveryReady()
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).rejects.toThrow(
      'waiting for evidence',
    )
    expect(sender.run).not.toHaveBeenCalled()
    expect(await f.client.qualityJourneyWorkAttempt.count({ where: { workItemId: f.discovery.scoutWorkItemId } })).toBe(
      0,
    )
  })
  it('dispatches Scout once with only the sealed pages after review, including after reconnect', async () => {
    const f = await discoveryReady(null, ['/help', '/unused'])
    const runScout = () => startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.connect())
    const first = await openCapture(f, 'checkout-browser', '/checkout', true)
    const before = await getManagedScoutEvidenceReview(f.scope, f.connect())
    expect(before).toMatchObject({ pages: [{ routeId: '/checkout' }], reviewHash: expect.any(String) })
    const reviewInput = { ...f.scope, discoveryRevisionId: f.discovery.id, reviewHash: before!.reviewHash! }
    try {
      await expect(sealManagedScoutEvidenceReview(reviewInput, f.connect())).rejects.toThrow(
        'Close the inspection browser',
      )
    } finally {
      await first.close()
    }
    const second = await openCapture(f, 'help-browser', '/help', true)
    await second.close()
    expect(first.receipt.snapshotId).toBe(managedScoutSnapshotId(f.discovery.id))
    expect(second.receipt.snapshotId).toBe(first.receipt.snapshotId)
    expect(second.artifactId).not.toBe(first.artifactId)
    await expect(runScout()).rejects.toThrow('operator to review')
    expect(await f.client.qualityJourneyWorkAttempt.count({ where: { workItemId: f.discovery.scoutWorkItemId } })).toBe(
      0,
    )
    expect(sender.run).not.toHaveBeenCalled()
    await expect(sealManagedScoutEvidenceReview(reviewInput, f.connect())).rejects.toThrow('inspected pages changed')
    const current = await getManagedScoutEvidenceReview(f.scope, f.connect())
    expect(current?.pages.map(page => page.routeId).sort()).toEqual(['/checkout', '/help'])
    const acceptedReview = { ...reviewInput, reviewHash: current!.reviewHash! }
    await expect(
      sealManagedScoutEvidenceReview({ ...acceptedReview, targetProjectId: 'other-project' }, f.connect()),
    ).rejects.toThrow('no longer belong')
    await sealManagedScoutEvidenceReview(acceptedReview, f.connect())
    await sealManagedScoutEvidenceReview(acceptedReview, f.connect())
    const late = await openCapture(f, 'unused-browser', '/unused', true)
    await late.close()
    expect(await getManagedScoutEvidenceReview(f.scope, f.connect())).toMatchObject({
      pages: current?.pages,
      reviewHash: null,
    })
    sender.run.mockImplementation(async (prompt: string) => {
      const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
      expect(context.reviewedPages.map((page: { routeId: string }) => page.routeId).sort()).toEqual([
        '/checkout',
        '/help',
      ])
      expect(context).not.toHaveProperty('selectedSnapshot')
      expect(prompt).not.toContain('Private title')
      return JSON.stringify({
        factIndexes: context.reviewedPages.map(
          (page: { facts: Array<{ factIndex: number }> }) => page.facts[0].factIndex,
        ),
      })
    })
    await expect(runScout()).resolves.toMatchObject({ role: 'SCOUT', accepted: true })
    const revision = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    const bundle = JSON.parse(revision.targetObservationJson!)
    expect(bundle.targetSnapshot.snapshotId).toBe(first.receipt.snapshotId)
    expect(bundle.targetSnapshot.contentHash).not.toBe(first.contentHash)
    expect(bundle.targetSnapshot.contentHash).not.toBe(second.contentHash)
    expect(bundle.evidenceReceipts.map((page: { artifactId: string }) => page.artifactId).sort()).toEqual(
      [first.artifactId, second.artifactId].sort(),
    )
    expect(bundle.observations.map((page: { routeId: string }) => page.routeId).sort()).toEqual(['/checkout', '/help'])
    await expect(runScout()).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('retains the original attempt when a native Scout result omits a reviewed page', async () => {
    const f = await discoveryReady(null, ['/help'])
    for (const route of ['/checkout', '/help']) {
      const captured = await openCapture(f, `browser:${route.slice(1)}`, route, true)
      await captured.close()
    }
    const review = await getManagedScoutEvidenceReview(f.scope, f.connect())
    await sealManagedScoutEvidenceReview(
      { ...f.scope, discoveryRevisionId: f.discovery.id, reviewHash: review!.reviewHash! },
      f.connect(),
    )
    sender.run.mockResolvedValue('{"factIndexes":[0]}')
    const runScout = () => startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.connect())
    await expect(runScout()).rejects.toThrow('UNKNOWN')
    const attempts = await f.client.qualityJourneyWorkAttempt.findMany({
      where: { workItemId: f.discovery.scoutWorkItemId },
    })
    expect(attempts).toHaveLength(1)
    expect(JSON.parse(attempts[0].failureJson!)).toMatchObject({ stage: 'CONTRACT_PREFLIGHT' })
    expect(
      (await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } }))
        .targetObservationJson,
    ).toBeNull()
    await expect(runScout()).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('accepts both exact assignments through canonical gateways while preserving human gates', async () => {
    const f = await discoveryReady()
    const captured = await capture(f)
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).resolves.toMatchObject({
      role: 'RESOURCE_EXPLORER',
      accepted: true,
    })
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).resolves.toMatchObject({
      role: 'SCOUT',
      accepted: true,
    })
    expect(sender.run).toHaveBeenCalledTimes(2)
    const prompts = sender.run.mock.calls.map(call => call[0] as string)
    expect(prompts[0]).toContain('module:discovery-module')
    expect(prompts[1]).toContain(captured.receipt.snapshotId)
    for (const prompt of prompts) {
      expect(prompt).not.toContain('assignmentSecret')
      expect(prompt).not.toContain('Private title')
      expect(prompt).not.toContain('discoveryAuthTransitPolicyJson')
    }
    const revision = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    expect(revision.status).toBe('COMPLETED')
    expect(
      await f.client.qualityJourneyScenarioDecision.count({
        where: { portfolioRevision: { journeyId: f.scope.journeyId } },
      }),
    ).toBe(0)
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(2)
  })
  it('qualifies both structured plan-backed Discovery roles without bypassing the sealed-evidence gate', async () => {
    const f = await discoveryReady()
    const model = 'gpt-6.1-sol'
    const calls: object[] = []
    const transport = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (url === 'https://api.openai.com/v1/models')
        return Response.json({ models: [{ slug: model, visibility: 'list' }] })
      expect(url).toBe('https://api.openai.com/v1/responses')
      const body = JSON.parse(String(init?.body))
      if (
        Object.keys(body).some(key => !['model', 'store', 'stream', 'instructions', 'input', 'text'].includes(key)) ||
        body.store !== false ||
        body.stream !== true ||
        body.text?.format?.type !== 'json_schema'
      )
        return Response.json({ error: { code: 'subscription_sharing_unsupported_capability' } }, { status: 400 })
      expect(body.text.format.strict).toBe(true)
      expect(body.model).toBe(model)
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer fixture-only' })
      const prompt = body.input[0].content
      const context = JSON.parse(prompt.split('\n\n').find((part: string) => part.startsWith('{')))
      expect(body.text.format.schema).toEqual(context.outputSchema)
      expect(prompt).not.toContain('assignmentSecret')
      expect(prompt).not.toContain('Private title')
      expect(prompt).not.toContain('discoveryAuthTransitPolicyJson')
      calls.push(body.text.format.schema)
      const event = {
        type: 'response.completed',
        response: {
          id: 'discovery-fixture',
          status: 'completed',
          output: [
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: discoveryOutput(prompt) }] },
          ],
        },
      }
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CHATGPT', managedChatGptAccountKey: plan.account, managedWorkerModel: model },
    })
    sender.run.mockClear()
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).rejects.toThrow()
    await capture(f)
    vi.stubGlobal('fetch', transport)
    for (const role of ['RESOURCE_EXPLORER', 'SCOUT'] as const) {
      await expect(startAppManagedDiscovery({ ...f.input, role }, f.client)).resolves.toMatchObject({
        role,
        accepted: true,
      })
    }
    expect(calls).toHaveLength(2)
    const revision = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    expect(revision.status).toBe('COMPLETED')
    expect(
      await f.client.qualityJourneyScenarioDecision.count({
        where: { portfolioRevision: { journeyId: f.scope.journeyId } },
      }),
    ).toBe(0)
    expect(sender.run).not.toHaveBeenCalled()
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).rejects.toThrow()
    expect(calls).toHaveLength(2)
  })
  it('durably retains UNKNOWN and refuses replay after reconnect', async () => {
    const f = await discoveryReady()
    sender.run.mockRejectedValue(new Error('secret provider diagnostic'))
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).rejects.toThrow(
      'UNKNOWN',
    )
    const attempt = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: f.discovery.resourceWorkItemId },
    })
    expect(attempt.dispatchAdapterId).toBe('APP_SERVER_LOCAL_V1_DISCOVERY_RESOURCE_EXPLORER')
    expect(JSON.parse(attempt.failureJson!)).toMatchObject({ state: 'UNKNOWN' })
    expect(attempt.failureJson).not.toContain('secret provider diagnostic')
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.connect())).rejects.toThrow()
    expect(sender.run).toHaveBeenCalledTimes(1)
  })
  it('rejects credential-bearing output before canonical acceptance', async () => {
    const f = await discoveryReady()
    sender.run.mockResolvedValue(
      '{"toolName":"quality_journey_resource_resolution_submit","arguments":{"assignmentSecret":"injected"}}',
    )
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).rejects.toThrow(
      'failed validation',
    )
    expect(
      (await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } }))
        .resourceResolutionHash,
    ).toBeNull()
  })
  it('requires the current target scope', async () => {
    const f = await discoveryReady()
    await expect(
      startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER', targetProjectId: 'other-project' }, f.client),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(sender.run).not.toHaveBeenCalled()
  })

  it('serializes concurrent requests and prevents cross-role dispatch while native work is unresolved', async () => {
    const f = await discoveryReady()
    await capture(f)
    let release!: (value: string) => void
    sender.run.mockImplementation(
      () =>
        new Promise<string>(resolve => {
          release = resolve
        }),
    )
    const first = startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)
    await vi.waitFor(() => expect(sender.run).toHaveBeenCalledTimes(1))
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).rejects.toThrow()
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).rejects.toThrow('reconciliation')
    expect(await f.client.qualityJourneyWorkAttempt.count({ where: { workItemId: f.discovery.scoutWorkItemId } })).toBe(
      0,
    )
    release(discoveryOutput(sender.run.mock.calls[0]![0]))
    await expect(first).resolves.toMatchObject({ accepted: true })
    expect(sender.run).toHaveBeenCalledTimes(1)
  })
})

describe('proven Explorer rejection correction', () => {
  const pinnedExecutableFailure = {
    canonicalSubmissionStarted: false,
    detail: 'Managed Analysis requires pinned Codex 0.169.1; attempt outcome UNKNOWN',
    reason: 'NATIVE_SEND_DID_NOT_COMPLETE',
    refusalCategory: 'UNCLASSIFIED_REFUSAL',
    senderCleanupVerified: false,
    stage: 'NATIVE_SEND',
    state: 'UNKNOWN',
  }

  it.each(['SCOUT', 'RESOURCE_EXPLORER'] as const)(
    'refuses an incompatible executable before claiming new %s work',
    async role => {
      const f = await discoveryReady()
      const before = await f.client.qualityJourneyWorkAttempt.count()
      sender.verify.mockRejectedValue(new Error('unsupported executable'))
      await expect(startAppManagedDiscovery({ ...f.input, role }, f.client)).rejects.toThrow('unsupported executable')
      expect(await f.client.qualityJourneyWorkAttempt.count()).toBe(before)
      expect(sender.run).not.toHaveBeenCalled()
    },
  )

  async function executableRefused(role: 'SCOUT' | 'RESOURCE_EXPLORER') {
    const f = await discoveryReady()
    await capture(f)
    sender.run.mockRejectedValue(new Error('native UNKNOWN'))
    await expect(startAppManagedDiscovery({ ...f.input, role }, f.client)).rejects.toThrow('UNKNOWN')
    const original = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: role === 'SCOUT' ? f.discovery.scoutWorkItemId : f.discovery.resourceWorkItemId },
    })
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: original.id },
      data: { failureJson: JSON.stringify(pinnedExecutableFailure) },
    })
    return { ...f, original: { ...original, failureJson: JSON.stringify(pinnedExecutableFailure) } }
  }

  it.each(['SCOUT', 'RESOURCE_EXPLORER'] as const)(
    'reconciles exact historical pre-model %s refusal into a distinct bounded Discovery revision',
    async role => {
      const f = await executableRefused(role)
      const request = role === 'SCOUT' ? requestAppManagedScoutCorrection : requestAppManagedExplorerCorrection
      await request(f.input, f.client)
      const original = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: f.original.id } })
      expect(original).toMatchObject({ status: 'FAILED', failureJson: f.original.failureJson })
      const event = await f.client.qualityJourneyEvent.findFirstOrThrow({
        where: { journeyId: f.scope.journeyId, eventType: `${role}_RECONCILED_WITHOUT_COMMIT` },
      })
      expect(JSON.parse(event.payloadJson)).toMatchObject({
        reconciliationBasis: 'PRE_MODEL_EXECUTABLE_REFUSAL',
        nativeSendStarted: false,
        originalFailure: pinnedExecutableFailure,
      })
      const current = await getQualityJourney(f.scope, f.client)
      const retry = await createAppManagedDiscoveryCorrection(
        { ...f.scope, expectedStateHash: current.journey.stateHash },
        f.client,
      )
      expect(retry.discoveryRevision).toMatchObject({
        predecessorRevisionId: f.discovery.id,
        journeyId: f.scope.journeyId,
        targetObservationHash: null,
        resourceResolutionHash: null,
      })
      expect(retry.discoveryRevision.id).not.toBe(f.discovery.id)
      expect(sender.run).toHaveBeenCalledTimes(1)
    },
  )

  it('refuses nearby native failure shapes without modifying their consumed markers', async () => {
    const f = await executableRefused('SCOUT')
    for (const change of [
      { detail: 'Managed Analysis cleanup unverified; private root retained; attempt outcome UNKNOWN' },
      { detail: 'Managed Analysis timed out; attempt outcome UNKNOWN' },
      { canonicalSubmissionStarted: true },
      { senderCleanupVerified: true },
      { refusalCategory: 'CANONICAL_CONFLICT' },
      { nativeSendStarted: true },
    ]) {
      const failureJson = JSON.stringify({ ...pinnedExecutableFailure, ...change })
      await f.client.qualityJourneyWorkAttempt.update({ where: { id: f.original.id }, data: { failureJson } })
      await expect(requestAppManagedScoutCorrection(f.input, f.client)).rejects.toThrow('uncertain')
      expect(
        await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: f.original.id } }),
      ).toMatchObject({
        status: 'IN_PROGRESS',
        failureJson,
        dispatchReservedAt: f.original.dispatchReservedAt,
        dispatchStartedAt: f.original.dispatchStartedAt,
      })
    }
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('retries a settled legacy Grok inspection once without changing its Journey or approval', async () => {
    const f = await executableRefused('SCOUT')
    await f.client.qualityJourney.update({
      where: { id: f.scope.journeyId },
      data: { managedWorkerProvider: 'CURSOR' },
    })
    const failure = {
      ...pinnedExecutableFailure,
      detail: 'Grok Build sender did not complete; the original outcome may be unknown.',
    }
    const update = (extra: object) =>
      f.client.qualityJourneyWorkAttempt.update({
        where: { id: f.original.id },
        data: {
          managedDispatchIdentityJson: canonicalContractJson({
            provider: 'CURSOR',
            protocol: 'cursor-acp/v1',
            accountFingerprint: 'a'.repeat(64),
            bundleSha256: 'b'.repeat(64),
          }),
          failureJson: canonicalContractJson({ ...failure, ...extra }),
        },
      })
    await update({})
    await expect(retryAppManagedInspection(f.input, 'SCOUT', f.client)).rejects.toThrow('uncertain')
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: f.original.id },
      data: { leaseExpiresAt: new Date(0) },
    })
    for (const extra of [
      { refusalCategory: 'CANONICAL_CONFLICT' },
      { cleanupEvidence: 'UNCONFIRMED' },
      { canonicalSubmissionStarted: true },
    ]) {
      await update(extra)
      await expect(retryAppManagedInspection(f.input, 'SCOUT', f.client)).rejects.toThrow('uncertain')
    }
    await update({})
    const result = await retryAppManagedInspection(f.input, 'SCOUT', f.client)
    expect(result.discoveryRevision).toMatchObject({
      journeyId: f.scope.journeyId,
      cycleId: f.discovery.cycleId,
      analysisDecisionId: f.discovery.analysisDecisionId,
      predecessorRevisionId: f.discovery.id,
    })
    const replay = await retryAppManagedInspection(f.input, 'SCOUT', f.client)
    expect(replay.replayed).toBe(true)
    expect(replay.discoveryRevision.id).toBe(result.discoveryRevision.id)
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('allows explicit inspection recovery only with evidence that the Grok child closed', async () => {
    const f = await executableRefused('SCOUT')
    const failure = {
      ...pinnedExecutableFailure,
      detail: 'Grok Build sender did not complete; the original outcome may be unknown.',
      senderCleanupVerified: true,
    }
    const write = (closed: boolean) =>
      f.client.qualityJourneyWorkAttempt.update({
        where: { id: f.original.id },
        data: {
          managedDispatchIdentityJson: JSON.stringify({ provider: 'CURSOR', protocol: 'cursor-acp/v1' }),
          failureJson: canonicalContractJson({
            ...failure,
            ...(closed ? { cleanupEvidence: 'CURSOR_ACP_CHILD_CLOSED' } : {}),
          }),
        },
      })
    await write(false)
    await expect(requestAppManagedScoutCorrection(f.input, f.client)).rejects.toThrow('uncertain')
    await write(true)
    await requestAppManagedScoutCorrection(f.input, f.client)
    const fresh = await createAppManagedDiscoveryCorrection(
      { ...f.scope, expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash },
      f.client,
    )
    expect(fresh.discoveryRevision.id).not.toBe(f.discovery.id)
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('uses one exact selected snapshot and safely reconciles returned Scout validation failure while preserving accepted resources', async () => {
    const f = await discoveryReady()
    await capture(f, 'older-captured-checkout')
    const latest = await capture(f, 'latest-captured-checkout')
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)
    const before = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    sender.run.mockImplementation(async (prompt: string) => {
      const context = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
      expect(context.selectedSnapshot.snapshotId).toBe(latest.receipt.snapshotId)
      expect(context).not.toHaveProperty('assignment.evidence')
      return 'invalid JSON after the sender returned'
    })
    await expect(startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)).rejects.toThrow('UNKNOWN')
    const original = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: f.discovery.scoutWorkItemId },
    })
    expect(JSON.parse(original.failureJson!)).toMatchObject({ stage: 'OUTPUT_VALIDATION', senderCleanupVerified: true })
    await requestAppManagedScoutCorrection(f.input, f.client)
    const reconciled = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: original.id } })
    expect(reconciled).toMatchObject({
      status: 'FAILED',
      failureJson: original.failureJson,
      dispatchAdapterId: original.dispatchAdapterId,
      dispatchStartedAt: null,
      dispatchReservedAt: null,
    })
    expect(
      (await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } }))
        .resourceResolutionHash,
    ).toBe(before.resourceResolutionHash)
    const retryInput = { ...f.scope, expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash }
    const fresh = await createAppManagedDiscoveryCorrection(retryInput, f.client)
    expect(fresh.discoveryRevision.id).not.toBe(f.discovery.id)
    expect(sender.run).toHaveBeenCalledTimes(2)
  })
  it('corrects a rejected pair with exact feedback, keeping one Scout and the same revision', async () => {
    const f = await discoveryReady()
    await capture(f)
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)
    const before = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    sender.run.mockImplementationOnce(async (prompt: string) => {
      const choice = JSON.parse(discoveryOutput(prompt))
      choice.classifications.push(choice.classifications[0])
      return JSON.stringify(choice)
    })
    await startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)
    expect(sender.run).toHaveBeenCalledTimes(3)
    expect(sender.run.mock.calls[2]![0]).toContain('Previous selection data')
    expect(sender.run.mock.calls[2]![0]).not.toContain('Use the frozen checkout module.')
    expect(sender.run.mock.calls[2]![0]).toContain('classifications[1] duplicates classifications[0]')
    expect(
      await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } }),
    ).toMatchObject({ status: 'COMPLETED', targetObservationHash: before.targetObservationHash })
  })
  async function rejectedExplorer() {
    const f = await discoveryReady()
    await capture(f)
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await startAppManagedDiscovery({ ...f.input, role: 'SCOUT' }, f.client)
    sender.run.mockImplementation(async (prompt: string) => {
      const candidate = JSON.parse(discoveryOutput(prompt))
      candidate.classifications[0].resourceIndex = 999999
      return JSON.stringify(candidate)
    })
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).rejects.toThrow(
      'failed validation',
    )
    const original = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: f.discovery.resourceWorkItemId },
      orderBy: { attempt: 'desc' },
    })
    expect(JSON.parse(original.failureJson!)).toMatchObject({
      stage: 'CONTRACT_PREFLIGHT',
      senderCleanupVerified: true,
    })
    return { ...f, original }
  }

  it('stops at the authorization limit and permits one explicit resource-only retry per rejection', async () => {
    const f = await rejectedExplorer()
    expect(f.original.attempt).toBe(3)
    expect(sender.run.mock.calls[3]![0]).toContain('classifications[0].resourceIndex=999999 is outside')
    const retry = () => retryResourceSelection(f.input, f.original.id, false, f.client)
    expect((await retry()).replayed).toBe(false)
    expect((await retry()).replayed).toBe(true)
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    await startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)
    expect(sender.run).toHaveBeenCalledTimes(5)
    expect(
      (await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })).status,
    ).toBe('COMPLETED')
  })
  it('reconciles after lease expiry, preserves Scout and failure, then freezes configured setup in a separate canonical retry', async () => {
    const f = await rejectedExplorer()
    const before = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } })
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: f.original.id },
      data: { leaseExpiresAt: new Date(0) },
    })
    const correction = await requestAppManagedExplorerCorrection(f.input, f.client)
    expect(correction.replayed).toBe(false)
    expect(correction.workItemId).toBe(f.original.workItemId)
    const original = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: f.original.id } })
    expect(original).toMatchObject({
      status: 'FAILED',
      failureJson: f.original.failureJson,
      dispatchAdapterId: f.original.dispatchAdapterId,
      dispatchReservedAt: null,
      dispatchStartedAt: null,
    })
    const invalidated = await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({
      where: { id: f.discovery.id },
    })
    expect(invalidated).toMatchObject({
      status: 'INVALIDATED',
      resourceWorkItemId: before.resourceWorkItemId,
      targetObservationHash: before.targetObservationHash,
      targetObservationJson: before.targetObservationJson,
      analysisRevisionId: before.analysisRevisionId,
    })
    expect(await requestAppManagedExplorerCorrection(f.input, f.connect())).toEqual({ ...correction, replayed: true })
    expect(sender.run).toHaveBeenCalledTimes(4)
    const event = await f.client.qualityJourneyEvent.findFirstOrThrow({
      where: { journeyId: f.scope.journeyId, eventType: 'RESOURCE_EXPLORER_RECONCILED_WITHOUT_COMMIT' },
    })
    expect(JSON.parse(event.payloadJson)).toMatchObject({
      originalAttemptId: f.original.id,
      originalFailure: JSON.parse(f.original.failureJson!),
    })
    await f.client.environment.update({
      where: { id: 'discovery-env' },
      data: {
        username: 'scoped-user',
        passwordEnvironmentVariable: 'LOCAL_LOGIN_PASSWORD',
        scopeVersion: { increment: 1 },
      },
    })
    const retryInput = { ...f.scope, expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash }
    const retry = await createAppManagedDiscoveryCorrection(retryInput, f.client)
    expect((await createAppManagedDiscoveryCorrection(retryInput, f.connect())).replayed).toBe(true)
    const next = retry.discoveryRevision
    expect(next.id).not.toBe(f.discovery.id)
    expect(next.environmentRegistryHash).not.toBe(before.environmentRegistryHash)
    expect(next.analysisRevisionId).toBe(before.analysisRevisionId)
    expect(next.targetObservationHash).toBeNull()
    expect(next.resourceWorkItemId).not.toBe(before.resourceWorkItemId)
    expect(next.scoutWorkItemId).not.toBe(before.scoutWorkItemId)
    sender.run.mockImplementation(async (prompt: string) => discoveryOutput(prompt))
    const input = { ...f.scope, expectedStateHash: (await getQualityJourney(f.scope, f.client)).journey.stateHash }
    await expect(startAppManagedDiscovery({ ...input, role: 'SCOUT' }, f.client)).rejects.toThrow(
      'waiting for evidence',
    )
    await expect(startAppManagedDiscovery({ ...input, role: 'RESOURCE_EXPLORER' }, f.client)).resolves.toMatchObject({
      accepted: true,
    })
    const fresh = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: next.resourceWorkItemId },
    })
    expect(fresh.id).not.toBe(original.id)
    expect(fresh.authorizationId).not.toBe(original.authorizationId)
    expect(fresh.assignmentId).not.toBe(original.assignmentId)
    await capture({ ...f, discovery: next })
    await expect(startAppManagedDiscovery({ ...input, role: 'SCOUT' }, f.client)).resolves.toMatchObject({
      accepted: true,
    })
    expect(sender.run).toHaveBeenCalledTimes(6)
    expect((await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: next.id } })).status).toBe(
      'COMPLETED',
    )
    expect(
      (await f.client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: f.discovery.id } }))
        .targetObservationHash,
    ).toBe(before.targetObservationHash)
  })

  it('refuses uncertain native work and preserves its original markers', async () => {
    const f = await discoveryReady()
    sender.run.mockRejectedValue(new Error('native UNKNOWN'))
    await expect(startAppManagedDiscovery({ ...f.input, role: 'RESOURCE_EXPLORER' }, f.client)).rejects.toThrow(
      'UNKNOWN',
    )
    const before = await f.client.qualityJourneyWorkAttempt.findFirstOrThrow({
      where: { workItemId: f.discovery.resourceWorkItemId },
    })
    await expect(requestAppManagedExplorerCorrection(f.input, f.client)).rejects.toThrow('uncertain')
    expect(await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: before.id } })).toEqual(before)
    expect(sender.run).toHaveBeenCalledTimes(1)
  })

  it('refuses partial success evidence, ownership change and frozen-scope changes without mutating the original', async () => {
    const f = await rejectedExplorer()
    await f.client.qualityJourneyWorkAttempt.update({
      where: { id: f.original.id },
      data: { resultHash: `sha256:${'a'.repeat(64)}` },
    })
    await expect(requestAppManagedExplorerCorrection(f.input, f.client)).rejects.toThrow('no exact failed')
    await f.client.qualityJourneyWorkAttempt.update({ where: { id: f.original.id }, data: { resultHash: null } })
    await f.client.environment.update({ where: { id: 'discovery-env' }, data: { baseUrl: 'http://127.0.0.1:44082' } })
    await expect(requestAppManagedExplorerCorrection(f.input, f.client)).rejects.toThrow('stale')
    const after = await f.client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: f.original.id } })
    expect(after).toEqual(f.original)
    const session = (await f.client.qualityJourney.findUniqueOrThrow({ where: { id: f.scope.journeyId } }))
      .currentCoordinatorSessionId!
    await f.client.qualityJourneyCoordinatorSession.update({
      where: { id: session },
      data: { ownerPrincipalId: 'different-owner' },
    })
    await expect(requestAppManagedExplorerCorrection(f.input, f.client)).rejects.toThrow('original current')
    expect(sender.run).toHaveBeenCalledTimes(4)
  })
})

it('recovers an interrupted first navigation automatically and bounds retries across reloads', async () => {
  const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
  const f = await discoveryReady(null, [], 'new')
  expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({ status: 'AUTHORIZE', version: 0 })
  expect(await readJourneyDesigner({ ...f.scope, targetProjectId: 'unrelated' }, f.client)).toBeNull()
  const launch = vi.spyOn(await import('./journey-observer-runtime'), 'startJourneyObserver').mockResolvedValue({
    page: {} as import('playwright').Page,
    close: vi.fn(),
  })
  const observe = vi
    .spyOn(await import('./journey-observer'), 'observeJourney')
    .mockImplementation(async (_page, _scope, _plan, hooks) => {
      await hooks.before({ probeId: 'stock', action: 'navigate', step: 1 })
      throw new Error('Lost navigation acknowledgement')
    })
  try {
    await expect(
      saveJourneyDesigner(
        {
          ...f.input,
          version: 0,
          command: {
            type: 'authorize',
            environmentId: 'discovery-env',
            allowSearch: false,
            probes: [
              {
                kind: 'inspect',
                id: 'stock',
                route: '/checkout',
                expected: 'Card checkout',
                requirementIds: ['REQ-PAYMENT'],
              },
            ],
          },
        },
        f.client,
      ),
    ).rejects.toThrow('Inspection stopped')
    const reloaded = await readJourneyDesigner(f.scope, f.client)
    expect(reloaded).toMatchObject({ status: 'ATTENTION', automatic: true, interruptedPage: '/checkout' })
    await expect(
      saveJourneyDesigner({ ...f.input, version: reloaded!.version, command: { type: 'resume' } }, f.client),
    ).rejects.toThrow('Reload')
    expect(launch).toHaveBeenCalledTimes(1)
    const { continueAppManagedJourney, readAppManagedJourneyContinuation } =
      await import('./app-managed-progression-service')
    for (const attempt of [2, 3]) {
      const next = await readAppManagedJourneyContinuation(f.input, f.client)
      if (next?.role !== 'DESIGN_INSPECTION') throw new Error('Expected automatic design recovery')
      await expect(continueAppManagedJourney(f.input, f.client)).rejects.toThrow('Inspection stopped')
      expect(launch).toHaveBeenCalledTimes(attempt)
      await expect(
        saveJourneyDesigner({ ...f.input, version: next.version, command: { type: 'automatic' } }, f.client),
      ).rejects.toThrow()
    }
    expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({ automatic: false, retryInspection: true })
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
    expect(launch).toHaveBeenCalledTimes(3)
    expect((await getQualityJourney(f.scope, f.client)).journey.stateHash).toBe(f.input.expectedStateHash)
  } finally {
    observe.mockRestore()
    launch.mockRestore()
  }
})

it('guards a sensitive design check before navigation and retries only a settled failure on the same approval', async () => {
  const { createServer } = await import('node:http')
  const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
  const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
  const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.method + ' ' + req.url)
    if (req.url !== '/checkout') return res.writeHead(404).end()
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<main><button><span>Card checkout</span></button></main>' +
          (hits.length <= 5
            ? '<script src="/missing.js"></script>'
            : '<img src="http://localhost:32198/blocked-by-policy.png">'),
      )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
    const f = await discoveryReady(null, [], 'new', origin)
    const { journey } = await getQualityJourney(f.scope, f.client)
    const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
      where: { id: journey.activeRevisionIds.journey },
    })
    await grantAnalysisBrowser(
      f.client,
      f.scope,
      { environmentIds: ['discovery-env'], objective: 'Check checkout' },
      revision.contentHash,
    )
    const grant = await readBrowserGrant(f.client, f.scope)
    await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
      grantHash: grant!.hash,
      pages: [
        {
          observed: true,
          path: '/checkout',
          controls: [{ role: 'button', name: 'Card checkout', region: 'main', enabled: true }],
        },
      ],
    })
    const read = () => readJourneyDesigner(f.scope, f.client)
    const first = await read()
    expect(first?.permission?.page).toBe(origin + '/checkout')
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
    await expect(
      saveJourneyDesigner({ ...f.input, version: 0, command: { type: 'automatic' } }, f.client),
    ).rejects.toThrow('Confirm')
    expect(hits).toEqual([])
    await saveJourneyDesigner(
      { ...f.input, version: 0, command: { type: 'allowPage', fingerprint: first!.permission!.fingerprint } },
      f.client,
    )
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
      role: 'DESIGN_INSPECTION',
      version: 1,
    })
    await saveJourneyDesigner({ ...f.input, version: 1, command: { type: 'automatic' } }, f.client)
    const failed = await read()
    expect(failed).toMatchObject({
      status: 'ATTENTION',
      retryInspection: true,
      questions: [],
      issues: [{ kind: 'technical', attempts: 3 }],
    })
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
    await saveJourneyDesigner({ ...f.input, version: failed!.version, command: { type: 'retryInspection' } }, f.client)
    const result = await read()
    expect(result?.status).toBe('READY')
    expect(result?.observations.at(-1)?.complete).toBe(true)
    expect(result?.checks.map(c => c.status)).toEqual(['UNRESOLVED', 'VERIFIED'])
    expect(hits).toEqual([...Array(3).fill(['GET /checkout', 'GET /missing.js']).flat(), 'GET /checkout'])
    const { defaultOperationDefinitions } = await import('@/lib/operation-catalog')
    const { readInternalDiscoveryAssignment } = await import('./quality-journey-discovery-service')
    const handler = defaultOperationDefinitions[0].handler
    const oldHash = handler.contentHash
    try {
      Object.assign(handler, { contentHash: 'sha256:' + 'c'.repeat(64) })
      expect(await read()).toMatchObject({ status: 'READY', discoveryRecovery: 'REFRESH' })
      await expect(readAppManagedJourneyContinuation(f.input, f.client)).rejects.toMatchObject({
        details: { staleDiscoveryRegistry: true },
      })
      const refresh = { ...f.input, version: result!.version, command: { type: 'refreshDiscovery' as const } }
      await expect(saveJourneyDesigner({ ...refresh, version: refresh.version - 1 }, f.client)).rejects.toThrow()
      expect(hits).toHaveLength(7)
      const nextHash = await saveJourneyDesigner(refresh, f.client)
      expect(nextHash).toBeTruthy()
      expect(nextHash).not.toBe(f.input.expectedStateHash)
      const after = await read()
      expect(after?.status).toBe('READY')
      expect(after?.discoveryRecovery).toBeUndefined()
      expect(after?.checks.at(-1)?.status).toBe('VERIFIED')
      await expect(saveJourneyDesigner(refresh, f.client)).rejects.toThrow()
      expect(hits).toHaveLength(8)
      const updated = await getQualityJourney(f.scope, f.client)
      expect(updated.journey.activeRevisionIds.analysis).toBe(journey.activeRevisionIds.analysis)
      expect(updated.journey.stateHash).toBe(nextHash)
      expect(
        await readAppManagedJourneyContinuation({ ...f.input, expectedStateHash: nextHash! }, f.client),
      ).toMatchObject({ role: 'SCOUT' })
      const active = await f.client.qualityJourney.findUniqueOrThrow({ where: { id: f.scope.journeyId } })
      for (const role of ['SCOUT', 'RESOURCE_EXPLORER'] as const) {
        const item = await f.client.qualityJourneyWorkItem.findFirstOrThrow({
          where: { ...f.scope, status: 'ELIGIBLE', role, id: { in: JSON.parse(active.activeWorkItemIdsJson) } },
        })
        await expect(readInternalDiscoveryAssignment(active, { ...item, role }, f.client)).resolves.toBeTruthy()
      }
    } finally {
      Object.assign(handler, { contentHash: oldHash })
    }
    expect(sender.run).not.toHaveBeenCalled()
  } finally {
    server.close()
  }
}, 30000)

it.each([true, false, 'discover'] as const)(
  'derives the approved search data in a signed-out browser when a post is available (%s)',
  async available => {
    const { createServer } = await import('node:http')
    const { readJourneyDesigner, saveJourneyDesigner, automaticDesignVersion } =
      await import('./journey-design-service')
    const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
    const hits: string[] = []
    let content = available
      ? '<article><h2>Apricot Jam</h2><p>Fresh marmalade recipes</p></article><article><h2>Pears</h2></article>'
      : '<h2>Latest posts</h2>'
    const server = createServer((req, res) => {
      hits.push(req.url!)
      if (req.url === '/missing.js') {
        res.writeHead(404).end()
        return
      }
      // Selection and empty-message discovery succeed. Only the following design navigation
      // fails, before a single field was filled.
      const missingScript = available && hits.length === 3 ? '<script src="/missing.js"></script>' : ''
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(
        `<header><form><input type="search" aria-label="Search posts" name="q"><button>Search</button></form></header>
        ${missingScript}<main><section>${content}</section></main>
        <script>document.forms[0].onsubmit=e=>{e.preventDefault();const q=e.target.q.value.toLowerCase();document.querySelector('section').innerHTML=('apricot jam'.startsWith(q)||q==='marmalade')?'<article><h2>Apricot Jam</h2></article>':'<h2>No results found</h2>'}</script>`,
      )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
      const f = await discoveryReady(null, ['/'], 'new', origin, available === 'discover' ? 'discover' : 'post')
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
        where: { id: journey.activeRevisionIds.journey },
      })
      await grantAnalysisBrowser(
        f.client,
        f.scope,
        { environmentIds: ['discovery-env'], objective: 'Check search' },
        revision.contentHash,
      )
      const grant = await readBrowserGrant(f.client, f.scope)
      await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
        grantHash: grant!.hash,
        pages: [
          {
            observed: true,
            path: '/',
            controls: [
              { role: 'link', name: 'Explore', region: 'header', enabled: true },
              { role: 'searchbox', name: 'Search posts', region: 'header', enabled: true },
            ],
          },
        ],
      })
      const first = await readJourneyDesigner(f.scope, f.client)
      expect(first?.searchRequest).toBeUndefined()
      expect(first?.automatic).toBe(true)
      expect(await automaticDesignVersion(f.scope, f.client)).toBe(0)
      expect(hits).toEqual([])
      const run = { ...f.input, version: 0, command: { type: 'automatic' as const } }
      await saveJourneyDesigner(run, f.client)
      const checked = await readJourneyDesigner(f.scope, f.client)
      expect(await automaticDesignVersion(f.scope, f.client)).toBe(available ? undefined : checked?.version)
      if (available) {
        expect(checked?.probes[1].expected).toBe('No results found')
        const absent = checked?.probes[1].query
        expect(absent).toMatch(/^[a-z]{16}$/)
        expect(checked?.probes.map(p => p.query)).toEqual([
          'Apricot Jam',
          absent,
          'aPRICOT jAM',
          'Aprico',
          'A',
          absent + '?!',
          expect.stringMatching(/^.{80}$/),
          'marmalade',
        ])
        expect(checked?.checks.map(c => c.status)).toEqual(Array(8).fill('VERIFIED'))
        expect(checked?.status).toBe('READY')
        expect(hits.filter(p => p === '/missing.js')).toHaveLength(1)
        // The UI projection keeps only the latest 100 checkpoints.
        const actions = await f.client.journeyDesignCheckpoint.findMany({
          where: { journeyId: f.scope.journeyId, operation: { in: ['retry_inspection', 'submit'] } },
          select: { operation: true, status: true },
        })
        expect(actions.filter(c => c.operation === 'retry_inspection')).toEqual([
          { operation: 'retry_inspection', status: 'RETRY_1' },
        ])
        expect(actions.filter(c => c.operation === 'submit' && c.status === 'DONE')).toHaveLength(8)
        expect(actions.filter(c => c.operation === 'submit' && c.status === 'RESERVED')).toHaveLength(8)
        expect(JSON.stringify(checked)).not.toContain('Fresh marmalade recipes')
        if (available === 'discover') {
          const { defaultOperationDefinitions } = await import('@/lib/operation-catalog')
          const handler = defaultOperationDefinitions[0].handler
          const oldHash = handler.contentHash
          try {
            Object.assign(handler, { contentHash: 'sha256:' + 'a'.repeat(64) })
            expect((await readJourneyDesigner(f.scope, f.client))?.discoveryRecovery).toBe('REFRESH')
            const refreshed = await saveJourneyDesigner(
              { ...f.input, version: checked!.version, command: { type: 'refreshDiscovery' } },
              f.client,
            )
            expect(refreshed).toBeTruthy()
            const fresh = await readJourneyDesigner(f.scope, f.client)
            expect(fresh?.status).toBe('READY')
            expect(fresh?.discoveryRecovery).toBeUndefined()
            expect(fresh?.probes).toEqual(checked?.probes)
          } finally {
            Object.assign(handler, { contentHash: oldHash })
          }
        }
      } else {
        expect(checked?.searchRequest).toBeUndefined()
        expect(checked?.automatic).toBe(true)
        const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
          role: 'DESIGN_INSPECTION',
          version: checked?.version,
        })
        expect(checked?.probes).toEqual([])
        expect(hits).toEqual(['/'])
        content =
          '<h1>Latest</h1><p>Featured <a href="/posts/1">Apricot Jam</a></p>' +
          '<a href="/posts/2"><h2>Apricot Jam</h2><p>unrelated content</p></a>' +
          '<a href="/posts/1"><h2>Apricot Jam</h2><p>Fresh marmalade recipes</p></a>'
        await saveJourneyDesigner({ ...f.input, version: checked!.version, command: { type: 'automatic' } }, f.client)
        const retried = await readJourneyDesigner(f.scope, f.client)
        expect(retried?.status).toBe('READY')
        expect(retried?.probes.at(-1)?.query).toBe('marmalade')
        expect(hits.every(h => h === '/')).toBe(true)
      }
      const before = hits.length
      await expect(saveJourneyDesigner(run, f.client)).rejects.toThrow()
      expect(hits).toHaveLength(before)
    } finally {
      server.close()
    }
  },
  90000,
)

it.each([false, true, 'mismatch'] as const)(
  'verifies seven independent search behaviors, isolating a blocked first case (%s)',
  async blockFirst => {
    const { createServer } = await import('node:http')
    const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
    const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
    const hits: string[] = []
    const server = createServer((req, res) => {
      hits.push(req.url!)
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          `<header><a href="/">Explore</a><form><input type="search" aria-label="Search posts" name="q"><button>Search</button></form></header><main><section></section></main><script>document.forms[0].onsubmit=e=>{e.preventDefault();if(${blockFirst === true && hits.length === 1}){fetch('/write',{method:'POST'});return}document.querySelector('section').innerHTML='apricot'.startsWith(e.target.q.value.toLowerCase())&& !${blockFirst === 'mismatch'}?'<a href="/">Apricot Jam</a>':'<h2>No posts found</h2>'}</script>`,
        )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
      const f = await discoveryReady(null, ['/'], 'new', origin, true)
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
        where: { id: journey.activeRevisionIds.journey },
      })
      await grantAnalysisBrowser(
        f.client,
        f.scope,
        { environmentIds: ['discovery-env'], objective: 'Check search' },
        revision.contentHash,
      )
      const grant = await readBrowserGrant(f.client, f.scope)
      await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
        grantHash: grant!.hash,
        pages: [
          {
            observed: true,
            path: '/',
            controls: [
              { role: 'link', name: 'Explore', region: 'header', enabled: true },
              { role: 'searchbox', name: 'Search posts', region: 'header', enabled: true },
            ],
          },
        ],
      })
      const first = await readJourneyDesigner(f.scope, f.client)
      expect(first).toMatchObject({
        status: 'AUTHORIZE',
        automatic: false,
        searchRequest: { label: 'Search posts', match: true, empty: true },
      })
      const match = { query: 'Apricot', expected: 'Apricot Jam' }
      await expect(
        saveJourneyDesigner({ ...f.input, version: 0, command: { type: 'searchExamples', match } }, f.client),
      ).rejects.toThrow('distinct public')
      expect(hits).toEqual([])
      await saveJourneyDesigner(
        {
          ...f.input,
          version: 0,
          command: { type: 'searchExamples', match, empty: { query: 'zzfixture', expected: 'No posts found' } },
        },
        f.client,
      )
      let checked = await readJourneyDesigner(f.scope, f.client)
      if (blockFirst === 'mismatch') {
        expect(checked).toMatchObject({ status: 'READY', retryInspection: false })
        expect(checked?.issues?.every(i => !i.open)).toBe(true)
        expect(checked?.checks.filter(c => c.status === 'ACTION_OBSERVED').length).toBeGreaterThan(0)
        const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({ role: 'SCOUT' })
        // Reproduce an unclaimed Journey saved before completed actions could carry findings.
        const saved = await f.client.journeyDesign.findFirstOrThrow({ where: f.scope })
        const stored = JSON.parse(saved.planJson!)
        for (const item of checked!.issues!) {
          delete stored.pins[item.probeId]
          await f.client.journeyDesignQuestion.create({
            data: {
              ...f.scope,
              id: 'previous-' + item.id,
              discoveryRevisionId: saved.discoveryRevisionId!,
              probeId: item.probeId,
              verificationId: item.id,
              prior: '',
              current: item.current,
              reason: item.reason,
              open: true,
            },
          })
        }
        await f.client.journeyDesign.update({
          where: { journeyId: f.scope.journeyId },
          data: { status: 'QUESTIONS', planJson: canonicalContractJson(stored) },
        })
        const { defaultOperationDefinitions } = await import('@/lib/operation-catalog')
        const handler = defaultOperationDefinitions[0].handler
        const prior = handler.contentHash
        try {
          Object.assign(handler, { contentHash: 'sha256:' + 'd'.repeat(64) })
          expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({ automatic: true })
          expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
            role: 'DESIGN_INSPECTION',
          })
          await saveJourneyDesigner({ ...f.input, version: checked!.version, command: { type: 'automatic' } }, f.client)
          const updated = await getQualityJourney(f.scope, f.client)
          expect(updated.journey.activeRevisionIds.analysis).toBe(journey.activeRevisionIds.analysis)
          expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({
            status: 'READY',
            retryInspection: false,
          })
          expect(
            await readAppManagedJourneyContinuation(
              { ...f.input, expectedStateHash: updated.journey.stateHash },
              f.client,
            ),
          ).toMatchObject({ role: 'SCOUT' })
        } finally {
          Object.assign(handler, { contentHash: prior })
        }
        return
      }
      if (blockFirst) {
        expect(checked?.checks.map(c => c.status)).toEqual(['UNRESOLVED', ...Array(6).fill('VERIFIED')])
        expect(checked?.retryInspection).toBe(true)
        expect(hits.length).toBe(7)
        await saveJourneyDesigner(
          { ...f.input, version: checked!.version, command: { type: 'retryInspection' } },
          f.client,
        )
        checked = await readJourneyDesigner(f.scope, f.client)
        expect(hits.length).toBe(8)
      }
      expect(checked?.checks.filter(c => c.status === 'VERIFIED')).toHaveLength(7)
      expect(checked?.status).toBe('READY')
      expect(checked?.probes.map(p => p.query)).toEqual([
        'Apricot',
        'zzfixture',
        'APRICOT',
        'Apri',
        'A',
        'zzfixture?!',
        expect.stringMatching(/^.{80}$/),
      ])
      expect(checked?.probes.map(p => p.criterionIndices)).toEqual(
        Array.from({ length: 7 }, (_, i) => [2 * i, 2 * i + 1]),
      )
      expect(hits.every(url => url === '/')).toBe(true)
    } finally {
      server.close()
    }
  },
  90000,
)

it.each(['Latest', 'Delete entry', 'Newest', 'Featured', 'Recent', 'Popular'])(
  'checks the managed interaction %s with permission only for consequences',
  async control => {
    const { createServer } = await import('node:http')
    const { readJourneyDesigner, saveJourneyDesigner, automaticDesignVersion } =
      await import('./journey-design-service')
    const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
    const exerciseRetry = control === 'Latest' || control === 'Featured'
    const hits: string[] = []
    const server = createServer((req, res) => {
      hits.push(req.method + ' ' + req.url)
      if (control === 'Popular') {
        res
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end(
            req.method === 'POST'
              ? 'New catalog'
              : "<main><button onclick=\"fetch('/vote',{method:'POST'}).then(r=>r.text()).then(text=>document.querySelector('output').textContent=text)\">Popular</button><output></output></main>",
          )
        return
      }
      if ((control === 'Featured' && hits.length === 2) || (control === 'Recent' && hits.length <= 3)) {
        req.socket.destroy()
        return
      }
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          (control === 'Newest' ? '<header><button>Newest</button></header>' : '') +
            (control === 'Featured' && hits.length === 1
              ? "<main><button onclick=\"fetch('/write',{method:'POST'})\">Featured</button></main>"
              : "<main><button onclick=\"document.querySelector('output').textContent='" +
                (exerciseRetry && hits.length === 1 ? 'Old catalog' : 'New catalog') +
                '\'">' +
                control +
                '</button><output></output></main>'),
        )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
      const f = await discoveryReady(null, ['/'], 'new', origin, false, control)
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
        where: { id: journey.activeRevisionIds.journey },
      })
      await grantAnalysisBrowser(
        f.client,
        f.scope,
        { environmentIds: ['discovery-env'], objective: 'Browse the catalog' },
        revision.contentHash,
      )
      const grant = await readBrowserGrant(f.client, f.scope)
      await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
        grantHash: grant!.hash,
        pages: [
          {
            observed: true,
            path: '/',
            controls: [
              { role: 'button', name: control, region: 'main', enabled: true },
              ...(control === 'Newest' ? [{ role: 'button', name: control, region: 'header', enabled: true }] : []),
            ],
          },
        ],
      })
      const read = () => readJourneyDesigner(f.scope, f.client)

      const first = await read()
      if (control === 'Newest') {
        expect(first?.targetChoice?.options).toHaveLength(2)
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        const choice = first!.targetChoice!.options.find(o => o.label.startsWith('Page body'))!
        const choose = (fingerprint: string) =>
          saveJourneyDesigner({ ...f.input, version: 0, command: { type: 'chooseTarget', fingerprint } }, f.client)
        await expect(choose('sha256:' + 'a'.repeat(64))).rejects.toThrow()
        expect(hits).toEqual([])
        await choose(choice.fingerprint)
        expect(await read()).toMatchObject({ status: 'READY', probes: [{ region: 'main', fieldName: 'Newest' }] })
        expect(hits).toEqual(['GET /'])
        return
      }
      if (control === 'Delete entry') {
        expect(first?.permission?.action).toBeTruthy()
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        expect(hits).toEqual([])
        await saveJourneyDesigner(
          { ...f.input, version: 0, command: { type: 'allowPage', fingerprint: first!.permission!.fingerprint } },
          f.client,
        )
      } else expect(first?.permission).toBeUndefined()
      const version = await automaticDesignVersion(f.scope, f.client)
      expect(version).toBe(control === 'Delete entry' ? 1 : 0)
      await saveJourneyDesigner({ ...f.input, version: version!, command: { type: 'automatic' } }, f.client)
      const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
      if (control === 'Popular') {
        const pending = await read()
        expect(pending?.permission?.once).toEqual('POST ' + origin + '/vote')
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        const allow = (fingerprint: string) =>
          saveJourneyDesigner(
            { ...f.input, version: pending!.version, command: { type: 'allowEffect', fingerprint } },
            f.client,
          )
        await expect(allow('sha256:' + '0'.repeat(64))).rejects.toThrow()
        expect(hits).toEqual(['GET /'])
        await allow(pending!.permission!.fingerprint)
        expect((await read())?.status).toBe('READY')
        await expect(allow(pending!.permission!.fingerprint)).rejects.toThrow()
        expect(hits).toEqual(['GET /', 'GET /', 'POST /vote'])
        return
      }
      if (control === 'Recent') {
        const failed = await read()
        expect(failed).toMatchObject({
          status: 'ATTENTION',
          automatic: false,
          retryInspection: true,
          issues: [{ kind: 'technical', attempts: 3, reason: 'DOCUMENT_UNAVAILABLE' }],
        })
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
        expect(hits).toHaveLength(3)
        await saveJourneyDesigner(
          { ...f.input, version: failed!.version, command: { type: 'retryInspection' } },
          f.client,
        )
      }
      if (exerciseRetry) {
        const finding = await read()
        if (control === 'Latest') {
          expect(finding).toMatchObject({
            status: 'READY',
            retryInspection: false,
            questions: [],
            issues: [{ kind: 'regression', reason: 'SIGNAL_NOT_FOUND', open: false }],
            checks: [{ status: 'ACTION_OBSERVED' }],
          })
          expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({ role: 'SCOUT' })
          expect(hits).toEqual(['GET /'])
          return
        }
        expect(finding).toMatchObject({ status: 'ATTENTION', questions: [], retryInspection: true })
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        expect(hits).toEqual(['GET /'])
        if (control === 'Featured') {
          const { hashCanonical } = await import('@/lib/quality-journey/analysis-contracts')
          const { checkpoint } = await import('./journey-design-knowledge')
          const design = await f.client.journeyDesign.findFirstOrThrow({ where: f.scope })
          const probeId = finding!.probes[0].id
          await f.client.journeyDesignQuestion.updateMany({ where: f.scope, data: { open: false } })
          for (const action of ['activate', 'navigate']) {
            const run = { ...f.scope, discoveryRevisionId: design.discoveryRevisionId!, runId: 'interrupted-' + action }
            const event = { probeId, action, step: 1 }
            await f.client.journeyDesign.update({
              where: { journeyId: f.scope.journeyId },
              data: { status: 'UNKNOWN', runId: run.runId, pendingOperation: hashCanonical({ run, event }) },
            })
            await checkpoint(f.client, run, action, 'RESERVED', event)
            await checkpoint(f.client, run, 'inspection', 'UNKNOWN')
            if (action === 'activate') {
              expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
              expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
              expect(await read()).toMatchObject({ status: 'UNKNOWN', retryInspection: false })
              await expect(
                saveJourneyDesigner(
                  { ...f.input, version: finding!.version, command: { type: 'retryInspection' } },
                  f.client,
                ),
              ).rejects.toThrow()
            } else {
              expect(await read()).toMatchObject({ status: 'ATTENTION', interruptedPage: '/', automatic: true })
              expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
                role: 'DESIGN_INSPECTION',
                version: finding!.version,
              })
            }
          }
          expect(hits).toEqual(['GET /'])
        }
        await saveJourneyDesigner(
          {
            ...f.input,
            version: finding!.version,
            command: { type: control === 'Featured' ? 'automatic' : 'retryInspection' },
          },
          f.client,
        )
      }
      const result = await read()
      expect(result?.status, JSON.stringify(result?.issues)).toBe('READY')
      expect(result?.issues).toEqual([])
      expect(hits).toEqual(
        Array(control === 'Recent' ? 4 : control === 'Featured' ? 3 : exerciseRetry ? 2 : 1).fill('GET /'),
      )
      if (control === 'Featured' || control === 'Recent') {
        const events = await f.client.journeyDesignCheckpoint.findMany({
          where: { ...f.scope, operation: 'navigate', status: 'INTERRUPTED' },
        })
        expect(events).toHaveLength(control === 'Featured' ? 1 : 3)
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({ role: 'SCOUT' })
      }
    } finally {
      server.close()
    }
  },
  30000,
)
