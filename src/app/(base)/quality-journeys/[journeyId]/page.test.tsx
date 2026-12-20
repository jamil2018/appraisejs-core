// @vitest-environment jsdom

import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// This page fixture represents default Journeys without a pinned extension.
vi.mock('./stages/pinned-stage', () => ({ PinnedStage: () => null }))
vi.mock('@/components/quality-journey/template-provenance', () => ({ TemplateProvenance: () => null }))
vi.mock('./managed-journey-progression', () => ({
  ManagedJourneyProgression: () => <span>Automatic progression</span>,
}))
const mocks = vi.hoisted(() => ({
  getAnalysis: vi.fn(),
  access: vi.fn(),
  disconnect: vi.fn(),
  designer: vi.fn(),
  getStatusSnapshot: vi.fn(),
  summarizeRunEvidence: vi.fn(),
  readStatus: vi.fn(),
  getJourney: vi.fn(),
  getScenarios: vi.fn(),
  getAutomation: vi.fn(),
  getExecution: vi.fn(),
  getFrozenExecution: vi.fn(),
  getScenarioSources: vi.fn(),
  getTriage: vi.fn(),
  notFound: vi.fn(),
  project: vi.fn(),
  discoverySetup: vi.fn(),
  getDiscovery: vi.fn(),
  preparationRecovery: vi.fn(),
  designCorrection: vi.fn(),
  triageRecovery: vi.fn(),
  attempts: vi.fn(),
  discoveryCaptureStatus: vi.fn(),
  managedScoutEvidenceReview: vi.fn(),
  providerChoices: vi.fn(),
  manualRecovery: vi.fn(),
  manualIssued: vi.fn(),
  manualChoices: vi.fn(),
  operatorTriage: vi.fn(),
  readConversation: vi.fn(),
  readEvidence: vi.fn(),
  chatFocus: vi.fn(),
}))

vi.mock('@/services/coordinator/journey-sign-in', () => ({ readJourneyAccess: mocks.access }))
vi.mock('../quality-journey-analysis-recovery-actions', () => ({ disconnectJourneySession: mocks.disconnect }))
vi.mock('@/services/coordinator/journey-design-service', () => ({ readJourneyDesigner: mocks.designer }))
vi.mock('@/actions/coordinator/journey-designer-actions', () => ({ saveJourneyDesignerAction: vi.fn() }))
vi.mock('@/services/coordinator/quality-journey-query-service', () => ({
  getQualityJourneyStatusSnapshot: mocks.getStatusSnapshot,
}))
vi.mock('@/services/test-run/run-evidence-summary-service', () => ({
  summarizeRunEvidence: mocks.summarizeRunEvidence,
}))
vi.mock('./managed-journey-ownership-control', () => ({
  ManagedJourneyOwnershipControl: ({ journeyId, projectId }: { journeyId: string; projectId: string }) => (
    <p>
      Ownership controls for {journeyId} in {projectId}
    </p>
  ),
}))
vi.mock('./managed-scenario-automation-control', () => ({
  ManagedScenarioAutomationControl: ({
    role,
    correction,
  }: {
    role: string
    correction?: { detail: string } | null
  }) => (
    <p>
      Preparation controls for {role}
      {correction ? `: ${correction.detail}` : ''}
    </p>
  ),
}))
vi.mock('./managed-triage-control', () => ({
  ManagedTriageControl: () => <p>Managed triage controls</p>,
}))
vi.mock('./manual-automation-control', () => ({ ManualAutomationControl: () => <p>Manual preparation recovery</p> }))
vi.mock('./operator-triage-control', () => ({ OperatorTriageControl: () => <p>Operator report review</p> }))
vi.mock('@/services/coordinator/app-managed-automation-manual-recovery', () => ({
  getAppManagedAutomatorManualRecovery: mocks.manualRecovery,
  observePendingManualAutomationRecovery: mocks.manualIssued,
  getAppManagedManualAutomationDraftContext: mocks.manualChoices,
}))
vi.mock('@/services/coordinator/app-managed-triage-service', () => ({
  getOperatorTriageAvailable: mocks.operatorTriage,
}))
vi.mock('@/services/coordinator/app-managed-discovery-capture', () => ({
  getAppManagedAnonymousDiscoveryCaptureStatus: mocks.discoveryCaptureStatus,
}))
vi.mock('@/services/coordinator/app-managed-discovery-evidence', () => ({
  getManagedScoutEvidenceReview: mocks.managedScoutEvidenceReview,
}))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readManagedJourneyProviderChoices: mocks.providerChoices,
  readCurrentManagedJourneyProviderChoices: mocks.providerChoices,
}))
vi.mock('@/services/coordinator/app-managed-triage-recovery', () => ({
  getAppManagedTriageRecovery: mocks.triageRecovery,
}))
vi.mock('@/services/coordinator/quality-journey-closure-service', () => ({
  getQualityJourneyClosure: vi.fn().mockResolvedValue({
    receipt: null,
    contentHash: null,
    reportRevisionId: null,
    reportHash: null,
    unresolvedItems: [],
    blockers: [],
  }),
}))
vi.mock('@/services/conversation/journey-conversation-service', () => ({
  readJourneyConversation: mocks.readConversation,
}))
vi.mock('./journey-chat-focus', () => ({ readJourneyChatFocus: mocks.chatFocus }))
vi.mock('@/services/conversation/conversation-journey-evidence', () => ({
  readJourneyRunEvidence: mocks.readEvidence,
}))

vi.mock('@/config/db-config', () => ({
  default: {
    environment: { findMany: vi.fn().mockResolvedValue([]) },
    qualityJourneyWorkAttempt: { findMany: mocks.attempts },
    qualityJourneyRevision: {
      findFirst: vi.fn().mockResolvedValue({ contentJson: JSON.stringify({ objective: 'Checkout accepts cards' }) }),
    },
    qualityJourneyCoordinatorHandoff: { findFirst: vi.fn().mockResolvedValue(null) },
    qualityJourneyExecutionCycle: { findFirst: mocks.getFrozenExecution },
    qualityJourneyScenarioRevision: { findMany: mocks.getScenarioSources },
  },
}))
vi.mock('@/services/coordinator/quality-journey-execution-service', () => ({
  getQualityJourneyExecution: mocks.getExecution,
}))
vi.mock('../quality-journey-status-actions', () => ({ readQualityJourneyStatusAction: mocks.readStatus }))
vi.mock('../quality-journey-execution-actions', () => ({ qualityJourneyExecutionAction: vi.fn() }))

vi.mock('next/navigation', () => ({
  notFound: () => mocks.notFound(),
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.project }))
vi.mock('@/services/coordinator/quality-journey-discovery-service', () => ({
  getQualityJourneyDiscovery: mocks.getDiscovery,
}))
vi.mock('./managed-discovery-control', () => ({
  ManagedDiscoveryControl: ({
    journeyId,
    stateHash,
    enabled,
  }: {
    journeyId: string
    stateHash: string
    enabled: boolean
  }) => (
    <p>
      Discovery controls for {journeyId} at {stateHash} ({enabled ? 'enabled' : 'disabled'})
    </p>
  ),
}))
vi.mock('@/services/coordinator/quality-journey-managed-discovery-setup', () => ({
  getQualityJourneyAnalysisDiscoverySetup: mocks.discoverySetup,
}))
vi.mock('@/services/coordinator/app-managed-scenario-automation-recovery', () => ({
  getAppManagedPreparationRecovery: mocks.preparationRecovery,
  getAppManagedScenarioDesignCorrection: mocks.designCorrection,
}))
vi.mock('@/services/coordinator/quality-journey-analysis-service', () => ({
  getQualityJourneyAnalysis: mocks.getAnalysis,
}))
vi.mock('@/services/coordinator/quality-journey-scenario-service', () => ({
  getQualityJourneyScenarioPortfolio: mocks.getScenarios,
}))
vi.mock('@/services/coordinator/quality-journey-automation-service', () => ({
  getQualityJourneyAutomationContext: mocks.getAutomation,
}))
vi.mock('@/services/coordinator/quality-journey-triage-service', () => ({
  getQualityJourneyTriage: mocks.getTriage,
}))
vi.mock('@/services/coordinator/quality-journey-service', () => ({ getQualityJourney: mocks.getJourney }))
vi.mock('../quality-journey-actions', () => ({
  answerQualityJourneyAnalysisQuestionAction: vi.fn(),
  approveQualityJourneyAnalysisAction: vi.fn(),
  requestQualityJourneyAnalysisRevisionAction: vi.fn(),
}))

import QualityJourneyDetailPage from './page'
import { ServiceError } from '@/services/shared/errors'

const project = { id: 'project-1', displayName: 'Storefront' }
const digest = (character: string) => `sha256:${character.repeat(64)}`

const journey = (overrides: Record<string, unknown> = {}) => ({
  journey: {
    journeyId: 'journey-1',
    stage: 'ANALYSIS_REVIEW',
    hostingMode: 'APP_SERVER_LOCAL_V1',
    version: 1,
    stateHash: digest('a'),
    activeRevisionIds: {},
    analysisReviewHash: digest('b'),
    unresolvedQuestionIds: ['payment-method'],
    ...overrides,
  },
  runner: [{ role: 'REQUIREMENT_ANALYZER', stage: 'ANALYSIS_REVIEW', state: 'RUNNABLE', workItemId: 'work-1' }],
  workItems: [],
  blockers: [],
  events: [],
})

function analysisRevision({
  id,
  revision,
  publication,
  questionId,
}: {
  id: string
  revision: number
  publication: { reviewHash: string; publishedAt: Date } | null
  questionId: string
}) {
  return {
    id: `row-${id}`,
    artifactId: `artifact-${id}`,
    artifactRevisionId: id,
    revision,
    contentHash: digest(String(revision)),
    artifact: {
      artifactJson: JSON.stringify({
        objectives: [`Objective ${revision}`],
        scope: { included: ['Checkout'], excluded: [] },
        requirements: [],
        obligations: [],
        constraints: [],
        assumptions: [],
        risks: [],
        acceptanceSignals: [],
      }),
    },
    questions: [
      {
        id: `question-row-${revision}`,
        questionId,
        required: true,
        artifact: {
          artifactJson: JSON.stringify({ prompt: `Question for revision ${revision}`, rationale: 'Coverage.' }),
        },
        answers: [],
      },
    ],
    publication,
    decision: null,
  }
}

async function renderPage() {
  return render(
    await QualityJourneyDetailPage({
      params: Promise.resolve({ journeyId: 'journey-1' }),
      searchParams: Promise.resolve({ project: 'project-1' }),
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readConversation.mockResolvedValue(null)
  mocks.chatFocus.mockResolvedValue(null)
  mocks.designer.mockResolvedValue(null)
  mocks.readEvidence.mockResolvedValue(null)
  mocks.discoveryCaptureStatus.mockResolvedValue('MANUAL_REQUIRED')
  mocks.managedScoutEvidenceReview.mockResolvedValue(null)
  const readiness = {
    CODEX: { provider: 'CODEX', ready: true, state: 'ready', reason: null, actionLabel: null, settingsHref: '' },
    CLAUDE_CODE: {
      provider: 'CLAUDE_CODE',
      ready: true,
      state: 'ready',
      reason: null,
      actionLabel: null,
      settingsHref: '',
    },
    CURSOR: { provider: 'CURSOR', ready: true, state: 'ready', reason: null, actionLabel: null, settingsHref: '' },
  }
  mocks.providerChoices.mockReturnValue({ readiness, availableModels: {}, refreshing: false })
  mocks.readStatus.mockResolvedValue(null)
  mocks.getStatusSnapshot.mockResolvedValue(null)
  mocks.summarizeRunEvidence.mockReset()
  mocks.project.mockResolvedValue(project)
  mocks.getExecution.mockResolvedValue({ cycles: [], consents: [], proposals: [] })
  mocks.getScenarioSources.mockResolvedValue([])
  mocks.discoverySetup.mockResolvedValue({ ready: true, missing: [] })
  mocks.preparationRecovery.mockResolvedValue(null)
  mocks.designCorrection.mockResolvedValue(null)
  mocks.triageRecovery.mockResolvedValue(null)
  mocks.manualRecovery.mockResolvedValue(null)
  mocks.manualIssued.mockResolvedValue(null)
  mocks.manualChoices.mockResolvedValue(null)
  mocks.operatorTriage.mockResolvedValue(false)
  mocks.attempts.mockResolvedValue([])
  mocks.getDiscovery.mockResolvedValue({ revisions: [], activeDiscoveryRevisionId: null })
  mocks.getJourney.mockResolvedValue(journey())
  mocks.getAnalysis.mockResolvedValue({ revisions: [] })
  mocks.getScenarios.mockResolvedValue({ portfolio: null })
  mocks.getAutomation.mockResolvedValue(null)
  mocks.getTriage.mockResolvedValue({ assignments: [], reports: [], activeReportRevisionId: null })
})

describe('QualityJourneyDetailPage', () => {
  it('combines page checks, design messages and clarification controls for a verified Journey', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    const stages = [
      { id: 'read', ordinal: 1, content: 'Checking the form', stage: 'DISCOVERY' },
      { id: 'draft', ordinal: 2, content: 'Reviewing a scenario', stage: 'SCENARIO_DESIGN' },
    ]
    mocks.readConversation.mockResolvedValue({ conversation: { id: 'thread' }, messages: [], stageMessages: stages })
    mocks.designer.mockResolvedValue({
      version: 1,
      status: 'AUTHORIZE',
      routes: ['/explore'],
      environments: [{ id: 'site', origin: 'https://example.test' }],
      requirements: [{ id: 'r', label: 'Check search' }],
      checks: [],
      questions: [],
      observations: [],
      probes: [],
      checkpoints: [],
    })
    await renderPage()
    const timeline = screen.getByRole('region', { name: 'Journey timeline' })
    expect(timeline.querySelectorAll('ol[aria-label="Agent stages"] > li')).toHaveLength(1)
    expect(timeline).toHaveTextContent('Scenario design')
    expect(timeline).not.toHaveTextContent('Inspection')
    expect(timeline).toHaveTextContent('Checking the form')
    expect(timeline).toHaveTextContent('Reviewing a scenario')
    expect(within(timeline).queryByRole('form', { name: 'Design scope' })).toBeNull()
  })

  it('offers scoped Disconnect in the Journey header after recovery has advanced to design', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.designer.mockResolvedValue({
      version: 1,
      status: 'READY',
      routes: [],
      environments: [],
      requirements: [],
      checks: [],
      questions: [],
      observations: [],
      probes: [],
      checkpoints: [],
    })
    mocks.access.mockResolvedValueOnce({ id: 'session', environment: 'Local', origin: 'http://127.0.0.1:44081' })
    mocks.disconnect.mockResolvedValueOnce({ success: false })
    await renderPage()
    expect(screen.getByText(/Exploration access.*Local.*127.0.0.1/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(mocks.disconnect).toHaveBeenCalledWith({ journeyId: 'journey-1', id: 'session' })
    expect(await screen.findByText(/Could not disconnect/)).toBeVisible()
  })

  it('shows a paused stage and stops automatic progression when unused assignments need refreshing', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.designer.mockResolvedValue({
      version: 28,
      status: 'READY',
      discoveryRecovery: 'REFRESH',
      routes: ['/'],
      environments: [],
      requirements: [],
      checks: [],
      questions: [],
      observations: [],
      probes: [],
      checkpoints: [],
    })
    await renderPage()
    const timeline = screen.getByRole('region', { name: 'Journey timeline' })
    expect(timeline).toHaveTextContent('Needs attention')
    expect(timeline).toHaveTextContent('Scenario design paused after an update')
    expect(timeline).not.toHaveTextContent('drafting scenarios')
    expect(within(timeline).getByRole('button', { name: 'Refresh and continue' })).toBeEnabled()
    expect(screen.queryByText('Automatic progression')).toBeNull()
  })

  it('shows automatic page recovery without interrupting the user for a decision', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.designer.mockResolvedValue({
      version: 22,
      status: 'ATTENTION',
      automatic: true,
      interruptedPage: '/catalog',
      retryInspection: true,
      routes: ['/catalog'],
      environments: [],
      requirements: [],
      checks: [],
      questions: [],
      observations: [],
      probes: [],
      checkpoints: [],
    })
    await renderPage()
    const timeline = screen.getByRole('region', { name: 'Journey timeline' })
    expect(timeline).toHaveTextContent('Retrying the interrupted page load')
    expect(timeline).not.toHaveTextContent(/Needs attention|Waiting for your answer/)
    expect(within(timeline).queryByRole('button', { name: 'Retry page load' })).toBeNull()
  })

  it('presents a failed page check as a retry, without requesting an answer', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.designer.mockResolvedValue({
      version: 23,
      status: 'ATTENTION',
      retryInspection: true,
      routes: ['/'],
      environments: [],
      requirements: [],
      checks: [],
      questions: [],
      issues: [
        { kind: 'technical', id: 'q', open: true, observationIds: [], probeId: 'inspect', reason: 'INCOMPLETE_STATE' },
      ],
      observations: [],
      probes: [
        { kind: 'inspect', id: 'inspect', region: 'header', expected: 'Explore', route: '/', requirementIds: [] },
      ],
      checkpoints: [{ operation: 'verify_scenario', status: 'QUESTIONS', time: new Date().toISOString() }],
    })
    await renderPage()
    const timeline = screen.getByRole('region', { name: 'Journey timeline' })
    expect(timeline).toHaveTextContent('Needs attention')
    expect(timeline).toHaveTextContent('Page check needs a retry')
    expect(timeline).toHaveTextContent('Appraise captured only part of the page.')
    expect(timeline).not.toHaveTextContent(/Waiting for your (answer|guidance)/)
    expect(within(timeline).getByRole('button', { name: 'Retry design' })).toBeVisible()
  })

  it('replaces the active stage message in place and keeps one plain statement on completion', async () => {
    let receive: ((event: MessageEvent<string>) => void) | undefined
    class TestEventSource {
      close() {}
      set onmessage(handler: (event: MessageEvent<string>) => void) {
        receive = handler
      }
    }
    vi.stubGlobal('EventSource', TestEventSource)
    mocks.getJourney.mockResolvedValue(journey({ stage: 'ANALYSIS', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    const snapshot = {
      journeyId: 'journey-1',
      targetProjectId: project.id,
      runtimeStatus: 'RUNNING',
      closed: false,
      lifecycle: { version: 1, stage: 'ANALYSIS', status: 'ACTIVE', stateHash: digest('a') },
      attention: { activeBlockers: [], unresolvedQuestionCount: 0 },
      activity: { id: 'running-attempt', role: 'REQUIREMENT_ANALYZER', running: true },
      agentProgress: {
        stage: 'ANALYSIS',
        role: 'REQUIREMENT_ANALYZER',
        attemptId: 'running-attempt',
        active: true,
        events: ['ASSIGNMENT_PREPARED', 'DISPATCHING'],
      },
    }
    try {
      const view = await renderPage()
      try {
        expect(receive).toBeDefined()
        const push = (data: object) => act(() => receive?.(new MessageEvent('message', { data: JSON.stringify(data) })))
        const board = within(screen.getByRole('list', { name: 'Conversation messages' }))
        push({ ...snapshot, targetProjectId: 'another-project', observedAt: '2026-11-29T10:00:00.000Z' })
        const timeline = screen.getByRole('region', { name: 'Journey timeline' })
        expect(timeline).not.toHaveTextContent('Handing the assignment to the agent')
        push({ ...snapshot, observedAt: '2026-11-29T10:00:01.000Z' })
        expect(timeline).toHaveTextContent('Handing the assignment to the agent')
        for (const [event, label] of [
          ['VERIFYING_ACCOUNT', 'Checking the selected account'],
          ['RUNTIME_REUSED', 'Reusing the verified provider setup'],
          ['REQUEST_SENT', 'Waiting for the agent’s response'],
        ]) {
          push({
            ...snapshot,
            observedAt: '2026-11-29T10:00:01.500Z',
            agentProgress: { ...snapshot.agentProgress, events: [event] },
          })
          expect(within(timeline).getByRole('status')).toHaveTextContent(label)
        }
        const commentary = 'Checking which parts of the brief need clarification.'
        const progress = { ...snapshot.agentProgress, events: ['TURN_STARTED'], messages: [commentary] }
        push({ ...snapshot, observedAt: '2026-11-29T10:00:02.000Z', agentProgress: progress })
        const status = within(timeline).getByRole('status')
        expect(status).toHaveTextContent(commentary)
        expect(status.querySelector('[data-agent-icon="search"]')).toBeVisible()
        expect(timeline.querySelectorAll('[data-agent-icon]')).toHaveLength(1)
        expect(board.queryByText(commentary)).toBeNull()
        const final = 'Identified two questions about search.'
        const note = { id: 'note', stage: 'ANALYSIS', attemptId: 'running-attempt', ordinal: 5, content: final }
        push({
          ...snapshot,
          observedAt: '2026-11-29T10:00:03.000Z',
          agentProgress: { ...progress, events: ['RESPONSE_STARTED'], messages: [commentary, final] },
          agentMessages: [note],
        })
        expect(timeline).not.toHaveTextContent(commentary)
        expect(within(timeline).getAllByText(final)).toHaveLength(1)
        expect(status.querySelector('[data-agent-icon="write"]')).toBeVisible()
        push({
          ...snapshot,
          runtimeStatus: 'QUEUED',
          activity: { ...snapshot.activity, running: false },
          observedAt: '2026-11-29T10:00:04.000Z',
          agentProgress: { ...progress, active: false, events: ['RESULT_RECORDED'] },
          agentMessages: [note],
        })
        expect(within(timeline).getAllByText(final)).toHaveLength(1)
        expect(within(timeline).getByRole('list', { name: 'Stage messages' })).toHaveTextContent(final)
        expect(timeline.querySelector('[data-agent-icon]')).toBeNull()
        expect(timeline).not.toHaveTextContent('Analyzed requirements')
        expect(board.queryByRole('log')).toBeNull()
      } finally {
        view.unmount()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('groups saved and live messages under their own stages without repeating the transcript', async () => {
    let receive: ((event: MessageEvent<string>) => void) | undefined
    class TestEventSource {
      close() {}
      set onmessage(handler: (event: MessageEvent<string>) => void) {
        receive = handler
      }
    }
    vi.stubGlobal('EventSource', TestEventSource)
    const inspection = { id: 'scout-message', ordinal: 2, content: 'I observed checkout.', stage: 'DISCOVERY' }
    const design = {
      id: 'design-message',
      ordinal: 3,
      content: 'I mapped the guest scenario.',
      stage: 'SCENARIO_DESIGN',
    }
    mocks.getJourney.mockResolvedValue(journey({ stage: 'SCENARIO_DESIGN', status: 'ACTIVE' }))
    mocks.readConversation.mockResolvedValue({
      conversation: { id: 'conversation-1' },
      messages: [inspection, design].map(message => ({
        ...message,
        role: 'APPRAISE',
        context: null,
        records: [],
      })),
      stageMessages: [inspection, design],
    })
    const view = await renderPage()
    try {
      const timeline = screen.getByRole('region', { name: 'Journey timeline' })
      const [inspectGroup, designGroup] = Array.from(timeline.querySelectorAll('ol[aria-label="Agent stages"] > li'))
      expect(designGroup.querySelector('summary')).toHaveAttribute('aria-current', 'step')
      expect(designGroup.querySelector('details')).toHaveAttribute('open')
      expect(inspectGroup.querySelector('details')).not.toHaveAttribute('open')
      expect(inspectGroup).toHaveTextContent(inspection.content)
      expect(designGroup).not.toHaveTextContent(inspection.content)
      expect(designGroup).toHaveTextContent(design.content)
      expect(within(timeline).queryByText('Test preparation')).not.toBeInTheDocument()
      expect(screen.getByRole('list', { name: 'Conversation messages' })).not.toHaveTextContent(design.content)

      const live = { id: 'prep-message', ordinal: 4, content: 'I prepared the checkout actions.', stage: 'AUTOMATION' }
      const payload = {
        journeyId: 'journey-1',
        targetProjectId: project.id,
        observedAt: '2026-11-29T10:00:03.000Z',
        lifecycle: { version: 2, stage: 'AUTOMATION', status: 'PAUSED', stateHash: digest('b'), activeRevisionIds: {} },
        attention: { activeBlockers: [], unresolvedQuestionCount: 0 },
        agentMessages: [design, live],
      }
      expect(receive).toBeDefined()
      const focusedSummary = designGroup.querySelector('summary')!
      focusedSummary.focus()
      expect(focusedSummary).toHaveFocus()
      act(() => receive?.(new MessageEvent('message', { data: JSON.stringify(payload) })))
      expect(focusedSummary).toHaveFocus()
      const prepareGroup = timeline.querySelectorAll('ol[aria-label="Agent stages"] > li')[2]
      expect(prepareGroup.querySelector('summary')).toHaveTextContent('Test preparation Paused')
      expect(prepareGroup).toHaveTextContent(live.content)
      expect(designGroup.querySelector('details')).not.toHaveAttribute('open')
      expect(designGroup).not.toHaveTextContent(live.content)
      expect(timeline.querySelectorAll('[aria-current="step"]')).toHaveLength(1)
      expect(within(timeline).getAllByText(design.content)).toHaveLength(1)
      expect(screen.getByRole('list', { name: 'Conversation messages' })).not.toHaveTextContent(live.content)
    } finally {
      view.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('shows only eligible manual preparation and operator report controls', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'AUTOMATION', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.manualIssued.mockResolvedValue({ eventId: 'manual-recovery' })
    mocks.manualChoices.mockResolvedValue({ choices: { bindings: [] } })
    const view = await renderPage()
    expect(screen.getByText('Manual preparation recovery')).toBeVisible()
    expect(mocks.manualIssued).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
    expect(mocks.manualChoices).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
    view.unmount()
    mocks.getJourney.mockResolvedValue(journey({ stage: 'TRIAGE', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.operatorTriage.mockResolvedValue(true)
    await renderPage()
    expect(screen.getByText('Operator report review')).toBeVisible()
    expect(mocks.operatorTriage).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
  })
  it('renders the Automation stage without loading draft choices when no manual recovery exists', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'AUTOMATION', status: 'ACTIVE', unresolvedQuestionIds: [] }))

    await renderPage()

    const header = screen.getByRole('heading', { level: 1 }).closest('header')
    expect(within(header!).getByText('Test preparation', { exact: true })).toBeVisible()
    expect(screen.queryByText('Manual preparation recovery')).not.toBeInTheDocument()
    expect(mocks.manualChoices).not.toHaveBeenCalled()
  })
  it('does not offer a fresh role launch after its current dispatch is consumed without a retained recovery', async () => {
    mocks.getJourney.mockResolvedValue({
      ...journey({ stage: 'AUTOMATION', status: 'ACTIVE', activeCycleId: 'cycle', activeWorkItemIds: ['work-auto'] }),
      workItems: [{ id: 'work-auto', cycleId: 'cycle', role: 'AUTOMATOR', currentAttempt: 1, status: 'IN_PROGRESS' }],
    })
    mocks.getScenarios.mockResolvedValue({ portfolio: { approvedIntentHash: digest('a'), scenarios: [] } })
    mocks.getAutomation.mockResolvedValue({ scenarioRevisionIds: ['first', 'second', 'third'], materializations: [] })
    mocks.attempts.mockResolvedValue([
      {
        id: 'attempt-auto',
        workItemId: 'work-auto',
        attempt: 1,
        status: 'IN_PROGRESS',
        startedAt: new Date(),
        completedAt: null,
        dispatchAdapterId: 'APP_SERVER_LOCAL_V1_PREPARATION_AUTOMATOR',
        failureJson: JSON.stringify({
          stage: 'SEMANTIC_VALIDATION',
          reason: 'SEMANTIC_VALIDATION_DID_NOT_COMPLETE',
          rejection: {
            kind: 'CANONICAL',
            message: 'Supplemental selectors are limited to noninteractive observation operations.',
          },
          candidate: { text: 'private preparation content' },
        }),
      },
    ])
    await renderPage()
    expect(screen.getByText('0 of 3 approved scenarios ready to run.')).toBeVisible()
    expect(
      screen.getByText('Supplemental selectors are limited to noninteractive observation operations.'),
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'add it in this project’s Locators' })).toHaveAttribute(
      'href',
      '/locators?project=project-1',
    )
    expect(screen.getByRole('link', { name: 'start a new Journey' })).toHaveAttribute(
      'href',
      '/quality-journeys/new?project=project-1',
    )
    expect(screen.queryByText('private preparation content')).not.toBeInTheDocument()
    expect(screen.queryByText('Preparation controls for AUTOMATOR')).not.toBeInTheDocument()
  })

  it('offers a distinct correction assignment for the consumed Designer with its exact rejection detail', async () => {
    mocks.getJourney.mockResolvedValue({
      ...journey({
        stage: 'SCENARIO_DESIGN',
        status: 'ACTIVE',
        activeCycleId: 'cycle',
        activeWorkItemIds: ['work-designer'],
      }),
      workItems: [
        {
          id: 'work-designer',
          cycleId: 'cycle',
          role: 'TEST_SCENARIO_DESIGNER',
          currentAttempt: 1,
          status: 'IN_PROGRESS',
        },
      ],
    })
    mocks.attempts.mockResolvedValue([
      {
        id: 'original',
        startedAt: new Date(),
        completedAt: null,
        workItemId: 'work-designer',
        attempt: 1,
        status: 'IN_PROGRESS',
        dispatchAdapterId: 'APP_SERVER_LOCAL_V1_PREPARATION_TEST_SCENARIO_DESIGNER',
      },
    ])
    mocks.designCorrection.mockResolvedValue({
      attemptId: 'original',
      failureHash: digest('f'),
      detail: 'arguments.portfolio.scenarios.3.enrichment.observationIds (too_small)',
    })
    await renderPage()
    expect(
      screen.getByText(/Preparation controls for TEST_SCENARIO_DESIGNER: arguments.portfolio.scenarios.3/),
    ).toBeInTheDocument()
    expect(mocks.designCorrection).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
  })

  it('offers retained Designer recovery during scenario review in the exact Journey project', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'SCENARIO_REVIEW', status: 'ACTIVE' }))
    mocks.preparationRecovery.mockResolvedValue({
      attemptId: 'attempt',
      candidateHash: digest('c'),
      detail: 'Retained proposal',
    })
    await renderPage()
    expect(screen.getByText('Preparation controls for TEST_SCENARIO_DESIGNER')).toBeInTheDocument()
    expect(mocks.preparationRecovery).toHaveBeenCalledWith({
      journeyId: 'journey-1',
      targetProjectId: 'project-1',
      role: 'TEST_SCENARIO_DESIGNER',
    })
  })

  it.each(['TRIAGE', 'SCENARIO_DESIGN', 'AUTOMATION', 'DISCOVERY'])(
    'continues active %s inside Appraise',
    async stage => {
      mocks.getJourney.mockResolvedValue(journey({ stage, status: 'ACTIVE', unresolvedQuestionIds: [] }))
      await renderPage()
      expect(screen.getByText('Automatic progression')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled()
      expect(screen.queryByText(/Preparation controls for|Managed triage controls/)).not.toBeInTheDocument()
    },
  )
  it('restores the managed inspected-page review from durable Journey state', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.getDiscovery.mockResolvedValue({
      activeDiscoveryRevisionId: 'discovery-1',
      revisions: [
        {
          id: 'discovery-1',
          scoutWorkItemId: 'scout-1',
          scoutScopeJson: JSON.stringify({ environmentIds: ['environment-1'], routes: ['/account', '/checkout'] }),
        },
      ],
    })
    mocks.managedScoutEvidenceReview.mockResolvedValue({
      discoveryRevisionId: 'discovery-1',
      pages: [{ artifactId: 'receipt-1', routeId: '/account', environmentId: 'environment-1' }],
      reviewHash: `sha256:${'a'.repeat(64)}`,
    })

    await renderPage()

    expect(mocks.managedScoutEvidenceReview).toHaveBeenCalledWith({
      journeyId: 'journey-1',
      targetProjectId: 'project-1',
    })
    expect(screen.getByRole('region', { name: 'Inspected pages review' })).toHaveTextContent('/account')
    expect(screen.getByRole('button', { name: 'Continue with inspected pages' })).toBeEnabled()
  })
  it('offers exact retained report recovery inside Appraise', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'TRIAGE', status: 'ACTIVE', unresolvedQuestionIds: [] }))
    mocks.triageRecovery.mockResolvedValue({ attemptId: 'triage-attempt', candidateHash: digest('c') })
    await renderPage()
    expect(screen.getByText('Managed triage controls')).toBeInTheDocument()
    expect(mocks.triageRecovery).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
  })
  it.each([
    {
      evidence: { reportByteVerification: 'verified', evidenceHealth: 'valid' },
      message: 'The run report is available. The agent’s analysis is unavailable.',
      link: true,
    },
    {
      evidence: { evidenceHealth: 'invalid_missing_report' },
      message: 'The agent’s analysis is unavailable. Appraise couldn’t verify a saved run report.',
      link: false,
    },
  ])(
    'distinguishes analysis failure from the state of the run report: $message',
    async ({ evidence, message, link }) => {
      const current = journey({
        stage: 'TRIAGE',
        status: 'ACTIVE',
        activeCycleId: 'cycle-1',
        unresolvedQuestionIds: [],
      })
      mocks.getJourney.mockResolvedValue(current)
      mocks.getStatusSnapshot.mockResolvedValue({
        journeyId: 'journey-1',
        targetProjectId: 'project-1',
        runtimeStatus: 'RECOVERY',
        observedAt: new Date().toISOString(),
        closed: false,
        lifecycle: current.journey,
        attention: { unresolvedQuestionCount: 0, activeBlockers: [] },
      })
      mocks.getExecution.mockResolvedValue({
        cycles: [
          {
            id: 'execution-1',
            status: 'COMPLETED',
            testRuns: [{ testRunId: 'run-1', runId: 'runtime-run-1', status: 'COMPLETED', result: 'PASSED' }],
            evidence: [{ id: 'receipt-1', receiptHash: digest('c') }],
          },
        ],
        consents: [],
        proposals: [],
      })
      mocks.summarizeRunEvidence.mockResolvedValue(evidence)

      await renderPage()

      const activity = within(screen.getByRole('region', { name: 'Appraise progress' }))
      expect(activity.getByRole('status')).toHaveTextContent(message)
      expect(mocks.summarizeRunEvidence).toHaveBeenCalledWith('runtime-run-1', undefined, undefined, {
        id: 'run-1',
        targetProjectId: 'project-1',
      })
      if (link)
        expect(activity.getByRole('link', { name: 'View run report' })).toHaveAttribute(
          'href',
          '/test-runs/run-1?project=project-1',
        )
      else expect(activity.queryByRole('link', { name: 'View run report' })).not.toBeInTheDocument()
      expect(screen.queryByText('Managed triage controls')).not.toBeInTheDocument()
    },
  )
  it('hides the old Scout recovery action while fresh discovery is underway', async () => {
    mocks.getJourney.mockResolvedValue({
      ...journey({ stage: 'DISCOVERY', status: 'ACTIVE', activeCycleId: 'cycle-1', unresolvedQuestionIds: [] }),
      workItems: [{ id: 'old-scout', role: 'SCOUT', status: 'SUPERSEDED', cycleId: 'cycle-1', currentAttempt: 1 }],
    })
    mocks.attempts.mockResolvedValue([
      {
        workItemId: 'old-scout',
        attempt: 1,
        dispatchAdapterId: 'APP_SERVER_LOCAL_V1_DISCOVERY_SCOUT',
        failureJson: '{"stage":"NATIVE_SEND"}',
      },
    ])
    await renderPage()
    expect(screen.queryByText(/Discovery controls for/)).not.toBeInTheDocument()
  })
  it('suspends work and offers one-click resume', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'DISCOVERY', status: 'PAUSED', unresolvedQuestionIds: [] }))
    await renderPage()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled()
    expect(screen.queryByText('Automatic progression')).not.toBeInTheDocument()
  })
  it('asks for the page to test before approving an unconfigured managed Journey', async () => {
    mocks.discoverySetup.mockResolvedValue({ ready: false, missing: [], needsTargetUrl: true })
    mocks.getAnalysis.mockResolvedValue({
      revisions: [
        {
          ...analysisRevision({
            id: 'analysis-1',
            revision: 1,
            publication: { reviewHash: digest('b'), publishedAt: new Date() },
            questionId: 'payment-method',
          }),
          questions: [],
        },
      ],
    })
    mocks.getJourney.mockResolvedValue(
      journey({ activeRevisionIds: { analysis: 'analysis-1' }, unresolvedQuestionIds: [] }),
    )
    await renderPage()
    expect(mocks.discoverySetup).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
    expect(screen.getByRole('textbox', { name: 'Which page should this Journey check?' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create module' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve criteria' })).toBeDisabled()
  })

  it('renders the active project-scoped Journey and blocks approval while required answers remain open', async () => {
    await renderPage()

    expect(screen.getByRole('heading', { name: 'Checkout accepts cards' })).toBeVisible()
    expect(screen.getByRole('list', { name: 'Conversation messages' })).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Journey stages' })).not.toBeInTheDocument()
    expect(screen.queryByText('Operational control')).not.toBeInTheDocument()
    expect(screen.queryByText('Open required questions')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Original brief' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message the assistant' })).toBeVisible()
    expect(mocks.getJourney).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
  })

  it('shows no pending decision once there are no open questions outside the review state', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'INTAKE', unresolvedQuestionIds: [] }))

    await renderPage()

    expect(screen.queryByText('Ready to review acceptance criteria')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve criteria' })).not.toBeInTheDocument()
  })

  it('keeps the report review in the main work area', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'REPORT_REVIEW', unresolvedQuestionIds: [] }))
    await renderPage()
    expect(
      within(screen.getByRole('region', { name: 'Current journey focus' })).getByText('Ready to review results'),
    ).toBeVisible()
    expect(screen.queryByRole('link', { name: 'View run results' })).not.toBeInTheDocument()
  })

  it('links directly to saved results from the Journey header while triage is underway', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'TRIAGE', unresolvedQuestionIds: [] }))
    mocks.getExecution.mockResolvedValue({
      cycles: [{ id: 'cycle-1', status: 'COMPLETED', testRuns: [], evidence: [] }],
      consents: [],
      proposals: [],
    })
    mocks.readConversation.mockResolvedValue({ conversation: { id: 'conversation-1' }, messages: [] })
    mocks.readEvidence.mockResolvedValue({
      latestCycleId: 'cycle-1',
      runs: [{ testRunId: 'run-1', title: 'Guest checkout', outcome: 'PASSED', steps: [] }],
    })

    await renderPage()

    const link = screen.getByRole('link', { name: 'View run results' })
    const results = screen.getByRole('article', { name: 'Result and evidence' })
    expect(screen.getByRole('region', { name: 'Journey timeline' })).toHaveTextContent(
      'Finished running the approved tests.',
    )
    expect(link.closest('header')).not.toBeNull()
    expect(link).toHaveAttribute('href', `#${results.id}`)
    expect(within(results).getByText('1 passed')).toBeVisible()
  })

  it('keeps the cockpit inside Run tests after the Journey reaches Results', async () => {
    mocks.getJourney.mockResolvedValue(journey({ stage: 'CLOSED', status: 'CLOSED', unresolvedQuestionIds: [] }))
    mocks.getExecution.mockResolvedValue({
      cycles: [
        {
          id: 'cycle-1',
          status: 'COMPLETED',
          browserEngine: 'CHROMIUM',
          testRuns: [{ testRunId: 'run', runId: 'runtime', status: 'COMPLETED', result: 'PASSED' }],
          evidence: [],
        },
      ],
      consents: [],
      proposals: [],
    })
    mocks.readEvidence.mockResolvedValue({
      latestCycleId: 'cycle-1',
      runs: [
        {
          executionCycleId: 'cycle-1',
          testRunId: 'run',
          runId: 'runtime',
          title: 'Search posts',
          outcome: 'PASSED',
          steps: [],
        },
      ],
    })
    await renderPage()
    const cockpit = screen.getByRole('region', { name: 'Run cockpit', hidden: true })
    expect(cockpit.closest('details')?.querySelector('summary')).toHaveTextContent('Run tests')
    const results = screen.getByRole('article', { name: 'Result and evidence' }).closest('details')!
    expect(results.querySelector('summary')).toHaveTextContent('Results')
    expect(results).not.toContainElement(cockpit)
    expect(results).toHaveTextContent('Search posts')
  })

  it('projects prepared automation without implying a TestRun exists', async () => {
    mocks.getScenarios.mockResolvedValue({ portfolio: { approvedIntentHash: digest('b'), scenarios: [] } })
    mocks.getJourney.mockResolvedValue(journey({ stage: 'AUTOMATION', unresolvedQuestionIds: [] }))
    mocks.getAutomation.mockResolvedValue({
      inputHash: digest('z'),
      inputHashes: [digest('z')],
      scopeHash: digest('y'),
      portfolioRevisionId: 'portfolio-r1',
      scenarioRevisionIds: ['scenario-r1'],
      materializations: [
        {
          scenarioRevisionId: 'scenario-r1',
          status: 'MATERIALIZED',
          suiteId: 'suite-1',
          testCaseId: 'case-1',
          preparationVerified: true,
          preparedCapsule: { id: 'prepared-1', status: 'PREPARED' },
        },
      ],
    })

    await renderPage()

    expect(screen.getByText('1 of 1 approved scenarios ready to run.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /open live run/i })).not.toBeInTheDocument()
    expect(mocks.getAutomation).toHaveBeenCalledWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
  })

  it('shows the prepared count once when the chat run card includes it', async () => {
    mocks.getScenarios.mockResolvedValue({ portfolio: { approvedIntentHash: digest('b'), scenarios: [] } })
    mocks.getJourney.mockResolvedValue({
      ...journey({
        stage: 'AUTOMATION',
        activeCycleId: 'cycle',
        activeWorkItemIds: ['work-auto'],
        unresolvedQuestionIds: [],
      }),
      workItems: [{ id: 'work-auto', cycleId: 'cycle', role: 'AUTOMATOR', currentAttempt: 1, status: 'IN_PROGRESS' }],
    })
    mocks.getAutomation.mockResolvedValue({
      scenarioRevisionIds: ['scenario-r1'],
      remediation: { verifiedExploreRepair: true },
      materializations: [{ scenarioRevisionId: 'scenario-r1', preparationVerified: true }],
    })
    mocks.attempts.mockResolvedValue([
      {
        id: 'attempt-auto',
        workItemId: 'work-auto',
        attempt: 1,
        dispatchAdapterId: 'APP_SERVER_LOCAL_V1_PREPARATION_AUTOMATOR',
        failureJson: JSON.stringify({
          stage: 'SEMANTIC_VALIDATION',
          reason: 'SEMANTIC_VALIDATION_DID_NOT_COMPLETE',
          rejection: {
            kind: 'CANONICAL',
            message: 'Supplemental selectors are limited to noninteractive observation operations.',
          },
        }),
      },
    ])
    mocks.readConversation.mockResolvedValue({ conversation: { id: 'conversation-1' }, messages: [] })
    mocks.chatFocus.mockResolvedValue({
      observation: null,
      card: <section aria-label="Test preparation">1 of 1 approved scenarios ready to run.</section>,
    })

    await renderPage()

    expect(screen.getAllByText('1 of 1 approved scenarios ready to run.')).toHaveLength(1)
    expect(
      screen.getByText('Appraise corrected the test-script timing issue. The rerun requires permission.'),
    ).toBeVisible()
    expect(
      screen.getByText('Supplemental selectors are limited to noninteractive observation operations.'),
    ).toBeVisible()
    expect(mocks.chatFocus).toHaveBeenCalledWith({
      projectId: 'project-1',
      journeyId: 'journey-1',
      savedConversationId: 'conversation-1',
    })
  })

  it('shows only the prepared operations frozen by the latest execution cycle', async () => {
    const user = userEvent.setup()
    mocks.getJourney.mockResolvedValue(journey({ stage: 'TRIAGE', unresolvedQuestionIds: [] }))
    mocks.getScenarios.mockResolvedValue({ portfolio: { scenarios: [] } })
    const cycle = (id: string) => ({ id, status: 'COMPLETED', testRuns: [], evidence: [] })
    mocks.getExecution.mockResolvedValue({
      cycles: [cycle('original-run'), cycle('rerun')],
      consents: [],
      proposals: [],
    })
    mocks.getFrozenExecution.mockResolvedValueOnce({
      preparedCapsulesJson: JSON.stringify([{ preparedCapsuleId: 'frozen-preparation' }]),
    })
    const operation = (id: string) => ({
      stepId: 'checkout-step',
      operation: { id },
      parameters: [],
      testData: [],
      locatorRequirements: [],
    })
    const materialization = (id: string, steps: Array<ReturnType<typeof operation>>) => ({
      status: 'MATERIALIZED',
      scenarioRevisionId: 'checkout-revision',
      preparedCapsule: {
        id,
        manifestJson: JSON.stringify({
          kind: 'PREPARED_RUNTIME_CAPSULE',
          sourceScenarioRevisionId: 'checkout-revision',
          steps,
        }),
      },
    })
    mocks.getAutomation.mockResolvedValue({
      scenarioRevisionIds: ['checkout-revision'],
      materializations: [
        materialization('frozen-preparation', [
          operation('browser.navigation.reload'),
          operation('browser.assertions.text'),
        ]),
        materialization('later-preparation', [operation('browser.forms.fill')]),
      ],
    })

    mocks.getScenarioSources.mockResolvedValueOnce([
      {
        scenarioRevisionId: 'checkout-revision',
        stableScenarioId: 'checkout',
        behavioralIntentJson: JSON.stringify({
          title: 'Earlier checkout',
          steps: [{ stepId: 'checkout-step', action: 'Recheck confirmation', expected: 'Order is visible' }],
        }),
      },
    ])
    await renderPage()
    expect(screen.getByRole('region', { name: 'Journey timeline' })).toHaveTextContent(
      'Prepared 2 actions · Recheck confirmation',
    )
    await user.click(screen.getByText('Test preparation', { selector: 'summary' }))
    await user.click(screen.getByText('Inspect prepared actions'))
    expect(screen.getByText('Earlier checkout')).toBeVisible()
    const list = screen.getByRole('list', { name: 'Operations for Recheck confirmation' })
    expect(within(list).getAllByRole('button')).toHaveLength(2)
    expect(list).toHaveTextContent('Browser.navigation.reload')
    expect(list).toHaveTextContent('Browser.assertions.text')
    expect(list).not.toHaveTextContent('Browser.forms.fill')
    expect(screen.getByText('Expected outcome · Order is visible')).toBeVisible()
    expect(mocks.getScenarioSources).toHaveBeenCalledWith({
      where: {
        scenarioRevisionId: { in: ['checkout-revision'] },
        portfolioRevision: { journeyId: 'journey-1', targetProjectId: project.id },
      },
      select: {
        scenarioRevisionId: true,
        stableScenarioId: true,
        behavioralIntentJson: true,
        decisions: { select: { actor: true, carriedFromDecisionId: true, decision: true, id: true } },
      },
    })
    expect(mocks.getFrozenExecution).toHaveBeenCalledWith({
      where: { id: 'rerun', journeyId: 'journey-1', targetProjectId: project.id },
      select: { preparedCapsulesJson: true },
    })
  })

  it('selects the latest unpublished successor during analysis so Q&A can continue after a revision request', async () => {
    const user = userEvent.setup()
    mocks.getJourney.mockResolvedValue(
      journey({
        stage: 'ANALYSIS',
        activeRevisionIds: { analysis: 'analysis-revision-1' },
        analysisReviewHash: digest('d'),
        unresolvedQuestionIds: ['question-successor'],
      }),
    )
    mocks.getAnalysis.mockResolvedValue({
      revisions: [
        analysisRevision({
          id: 'analysis-revision-1',
          revision: 1,
          publication: { reviewHash: digest('b'), publishedAt: new Date('2026-09-01T00:00:00.000Z') },
          questionId: 'question-predecessor',
        }),
        analysisRevision({
          id: 'analysis-revision-2',
          revision: 2,
          publication: null,
          questionId: 'question-successor',
        }),
      ],
    })

    await renderPage()

    const focus = within(screen.getByRole('region', { name: 'Current journey focus' }))
    expect(focus.getByRole('heading', { name: 'Question for revision 2' })).toBeInTheDocument()
    expect(focus.queryByText('How to connect the agent')).not.toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: /Your answer/ }), 'Wallet payment.')
    expect(screen.getByRole('button', { name: 'Record answer' })).toBeEnabled()
  })

  it('keeps the published predecessor contextual but not answerable while a requested successor is still absent', async () => {
    mocks.getJourney.mockResolvedValue(
      journey({
        stage: 'ANALYSIS',
        activeRevisionIds: { analysis: 'analysis-revision-1' },
        analysisReviewHash: digest('d'),
        unresolvedQuestionIds: ['question-predecessor'],
      }),
    )
    mocks.getAnalysis.mockResolvedValue({
      revisions: [
        analysisRevision({
          id: 'analysis-revision-1',
          revision: 1,
          publication: { reviewHash: digest('b'), publishedAt: new Date('2026-09-01T00:00:00.000Z') },
          questionId: 'question-predecessor',
        }),
      ],
    })

    await renderPage()

    expect(screen.getAllByText('Question for revision 1').length).toBeGreaterThan(0)
    expect(screen.queryByLabelText('Answer')).not.toBeInTheDocument()
  })

  it.each(['getJourney', 'getAnalysis'] as const)(
    'uses the Next missing-resource path when %s cannot find the Journey in the active project',
    async read => {
      mocks[read].mockRejectedValue(new ServiceError('missing', 'NOT_FOUND'))
      mocks.notFound.mockImplementation(() => {
        throw new Error('not found')
      })

      await expect(renderPage()).rejects.toThrow('not found')
    },
  )
})

it('shows managed runtime inside the current focus and omits desktop handoff', async () => {
  mocks.getJourney.mockResolvedValue(
    journey({
      hostingMode: 'APP_SERVER_LOCAL_V1',
      stage: 'ANALYSIS',
      unresolvedQuestionIds: [],
    }),
  )
  mocks.getAnalysis.mockResolvedValue({ revisions: [] })
  mocks.readStatus.mockResolvedValue({
    success: true,
    data: {
      journeyId: 'journey-1',
      targetProjectId: 'project-1',
      runtimeStatus: 'QUEUED',
      lifecycle: { stage: 'ANALYSIS', version: 1, stateHash: digest('a') },
    },
  })
  render(await QualityJourneyDetailPage({ params: Promise.resolve({ journeyId: 'journey-1' }) }))
  const focus = screen.getByRole('region', { name: 'Current journey focus' })
  expect(within(focus).getByRole('status')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Managed hosting ownership' })).not.toBeInTheDocument()
  expect(screen.queryByText(/Prepare a Codex prompt/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Codex/ })).not.toBeInTheDocument()
})

it('keeps the exact Journey return link when Claude Code needs sign-in', async () => {
  mocks.getJourney.mockResolvedValue(
    journey({
      stage: 'ANALYSIS',
      status: 'ACTIVE',
      managedWorkerProvider: 'CLAUDE_CODE',
      unresolvedQuestionIds: [],
    }),
  )
  const settingsHref =
    '/settings/agent-setup?provider=CLAUDE_CODE&project=project-1&returnTo=%2Fquality-journeys%2Fjourney-1%3Fproject%3Dproject-1%23current-work'
  const readiness = {
    CODEX: { provider: 'CODEX', ready: true, state: 'ready', reason: null, actionLabel: null, settingsHref: '' },
    CLAUDE_CODE: {
      provider: 'CLAUDE_CODE',
      ready: false,
      state: 'sign_in',
      reason: 'Claude Code needs your sign-in.',
      actionLabel: 'Sign in to Claude Code',
      settingsHref,
    },
    CURSOR: {
      provider: 'CURSOR',
      ready: false,
      state: 'unavailable',
      reason: 'Grok Build unavailable',
      actionLabel: null,
      settingsHref: '',
    },
  }
  mocks.providerChoices.mockReturnValue({ readiness, availableModels: {}, refreshing: false })
  render(
    await QualityJourneyDetailPage({
      params: Promise.resolve({ journeyId: 'journey-1' }),
      searchParams: Promise.resolve({ project: 'project-1' }),
    }),
  )
  expect(within(screen.getByRole('region', { name: 'Journey conversation' })).getByRole('status')).toHaveTextContent(
    'The selected assistant needs setup',
  )
  expect(screen.getByRole('link', { name: 'Sign in to Claude Code' })).toHaveAttribute('href', settingsHref)
  expect(screen.queryByText(/APPRAISE_|server owner|SHA-256/)).not.toBeInTheDocument()
  expect(mocks.providerChoices).toHaveBeenCalledWith({
    targetProjectId: 'project-1',
    returnTo: '/quality-journeys/journey-1?project=project-1#current-work',
  })
})

it('shows legacy migration ownership without desktop controls and retains history', async () => {
  mocks.getJourney.mockResolvedValue(
    journey({ hostingMode: 'EXTERNAL_LEGACY', stage: 'ANALYSIS', unresolvedQuestionIds: [] }),
  )
  mocks.getAnalysis.mockResolvedValue({ revisions: [] })
  render(await QualityJourneyDetailPage({ params: Promise.resolve({ journeyId: 'journey-1' }) }))
  expect(screen.getByText(/Ready to continue this journey in Appraise/)).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Managed hosting ownership' })).toHaveTextContent(
    'Ownership controls for journey-1 in project-1',
  )
  await userEvent.click(screen.getByText('History'))
  expect(screen.getByRole('link', { name: 'Browse files and evidence' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /Codex|prompt|takeover/i })).not.toBeInTheDocument()
})
