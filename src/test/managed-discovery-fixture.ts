import { seedHistoricalJourney } from '@/test/historical-journey-fixture'
import { seedPreDesignerHistory } from '@/test/migrated-test-database'
import { normalizeDiscoveryAuthTransitPolicyJson } from '@/lib/quality-journey/discovery-auth-transit-policy'
import { afterEach, beforeEach, vi, type Mock } from 'vitest'
import { createProviderFixture } from '@/test/quality-journey-provider-fixture'
import { getQualityJourney, submitDurableQualityJourneyCommand } from '@/services/coordinator/quality-journey-service'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import { startAppManagedAnalysis } from '@/services/coordinator/app-managed-analysis-service'
import { decideQualityJourneyAnalysis } from '@/services/coordinator/quality-journey-analysis-service'
import {
  captureQualityJourneyDiscoveryBrowserReceipt,
  closeQualityJourneyDiscoveryBrowserSession,
  startQualityJourneyDiscoveryBrowserSession,
  type DiscoveryBrowserRuntime,
} from '@/services/coordinator/quality-journey-discovery-browser-service'

type DiscoverySender = Record<'run' | 'verify' | 'claudeRun' | 'claudeBind', Mock>
type DiscoveryPlan = { account: string; token: string }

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

export function discoveryOutput(prompt: string) {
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

export function captureRuntime(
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

/**
 * Registers per-test setup and cleanup for managed Discovery suites. Each suite declares its own
 * hoisted sender and plan because vi.mock factories cannot be shared between files.
 */
type Charter = {
  objectives: string[]
  acceptanceSignals: string[]
  scope: { included: string[]; excluded: string[] }
  requirements: { statement: string }[]
  obligations: {
    obligationId: string
    searchCase?: string
    caseType?: 'CORE' | 'BOUNDARY'
    statement: string
    acceptanceSignals: string[]
  }[]
}
type SearchKind = true | 'post' | 'discover'

function describeSearch(charter: Charter) {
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

async function describeSearchCases(charter: Charter, search: SearchKind) {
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
  if (search === true) charter.obligations[0].statement = 'Use the fixed literal search term provided by the reviewer.'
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

function describeControl(charter: Charter, control: string) {
  charter.requirements[0].statement = 'Browse the catalog'
  charter.obligations[0].statement = 'Click “' + control + (control === 'Newest' ? '”.' : '” in the main area.')
  charter.objectives = charter.acceptanceSignals = charter.obligations[0].acceptanceSignals = ['“New catalog” appears.']
  charter.scope = { included: ['Browse the catalog.'], excluded: [] }
}

export function setupManagedDiscoveryFixture(sender: DiscoverySender, plan: DiscoveryPlan) {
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
      const charter: Charter = response.arguments.charter
      charter.objectives = charter.acceptanceSignals = ['Card checkout is visible.']
      charter.requirements[0].statement = charter.obligations[0].statement = charter.objectives[0]
      if (search) describeSearch(charter)
      charter.obligations[0].acceptanceSignals = charter.acceptanceSignals
      if (search) await describeSearchCases(charter, search)
      if (control) describeControl(charter, control)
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
  return { discoveryReady }
}

type ManagedDiscoveryFixture = Awaited<ReturnType<ReturnType<typeof setupManagedDiscoveryFixture>['discoveryReady']>>

export async function openCapture(
  f: ManagedDiscoveryFixture,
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
export async function capture(f: ManagedDiscoveryFixture, snapshotId = 'captured-checkout') {
  const captured = await openCapture(f, snapshotId, '/checkout', false)
  await captured.close()
  return captured
}
