import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn(), workerAvailability: vi.fn() }))

vi.mock('@/config/db-config', () => {
  const qualityJourney = { findMany: mocks.findMany, findFirst: mocks.findFirst }
  const tx = { qualityJourney, projectConversation: { findFirst: async () => null } }
  return {
    default: {
      qualityJourney,
      $transaction: (read: (client: typeof tx) => unknown) => read(tx),
    },
  }
})

vi.mock('./prepared-approved-intent', async importOriginal => ({
  ...(await importOriginal<typeof import('./prepared-approved-intent')>()),
  hasVerifiedPreparedIntent: (row: { verifiedPreparedIntent?: boolean }) => row.verifiedPreparedIntent === true,
}))

vi.mock('./app-managed-worker-pool', () => ({
  readAppManagedWorkerAvailability: mocks.workerAvailability,
}))

import { getQualityJourneyStatusSnapshot, listQualityJourneys } from './quality-journey-query-service'
import { recordAppManagedWorkerProgress } from './app-managed-worker-progress'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.workerAvailability.mockResolvedValue('READY')
})

describe('listQualityJourneys', () => {
  it('maps compact, UI-safe summaries from project-scoped journey records', async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: 'journey-1',
        hostingMode: 'EXTERNAL_LEGACY',
        stage: 'ANALYSIS_REVIEW',
        status: 'ACTIVE',
        activeCycleId: 'cycle-1',
        activeRevisionIdsJson: JSON.stringify({ journey: 'journey-revision-1', ignored: 12 }),
        unresolvedQuestionIdsJson: JSON.stringify(['question-1', 4]),
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T01:00:00.000Z'),
        revisions: [
          {
            id: 'requirement-1',
            revision: 1,
            contentHash: 'sha256:abc',
            contentJson: JSON.stringify({ objective: 'Checkout accepts cards', privateNote: 'do not expose' }),
          },
        ],
        _count: { analysisRevisions: 2 },
        blockers: [{ responsibleActor: 'HUMAN' }],
        executionConsents: [],
        coordinatorHandoffs: [
          {
            status: 'CONNECTED',
            launchedAt: new Date('2026-09-01T00:30:00.000Z'),
            connectedAt: new Date('2026-09-01T00:31:00.000Z'),
            expiresAt: new Date('2026-09-08T00:00:00.000Z'),
          },
        ],
      },
      {
        id: 'journey-2',
        stage: 'INTAKE',
        status: 'ACTIVE',
        activeCycleId: 'cycle-2',
        activeRevisionIdsJson: 'not-json',
        unresolvedQuestionIdsJson: 'not-json',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T01:00:00.000Z'),
        revisions: [{ id: 'requirement-2', revision: 1, contentHash: 'sha256:def', contentJson: JSON.stringify({}) }],
        _count: { analysisRevisions: 0 },
        blockers: [],
        executionConsents: [],
        coordinatorHandoffs: [],
      },
    ])

    await expect(listQualityJourneys({ targetProjectId: 'project-1' })).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'journey-1',
          activeRevisionIds: { journey: 'journey-revision-1' },
          unresolvedQuestionIds: ['question-1'],
          requirement: expect.objectContaining({ summary: 'Checkout accepts cards' }),
          blockerResponsibleActor: 'HUMAN',
        }),
        expect.objectContaining({
          id: 'journey-2',
          activeRevisionIds: {},
          unresolvedQuestionIds: [],
          requirement: expect.objectContaining({ summary: 'Requirement snapshot unavailable' }),
        }),
      ]),
    )
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { targetProjectId: 'project-1' } }))
    expect(mocks.findMany.mock.calls[0][0].include).not.toHaveProperty('coordinatorHandoffs')
  })

  it('does not project historical handoff state into operator summaries', async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: 'journey-expired',
        hostingMode: 'EXTERNAL_LEGACY',
        stage: 'ANALYSIS',
        status: 'ACTIVE',
        activeCycleId: 'cycle-1',
        activeRevisionIdsJson: '{}',
        unresolvedQuestionIdsJson: '[]',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T01:00:00.000Z'),
        revisions: [],
        _count: { analysisRevisions: 0 },
        blockers: [],
        executionConsents: [],
        coordinatorHandoffs: [
          {
            status: 'PREPARED',
            launchedAt: null,
            connectedAt: null,
            expiresAt: new Date('2020-01-01T00:00:00.000Z'),
          },
        ],
      },
    ])

    const [journey] = await listQualityJourneys({ targetProjectId: 'project-1' })
    expect(journey).not.toHaveProperty('handoff')
    expect(journey.hostingMode).toBe('EXTERNAL_LEGACY')
  })
})

describe('getQualityJourneyStatusSnapshot', () => {
  it('returns only project-scoped lifecycle observation and presentation-safe attention', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'journey-1',
      targetProjectId: 'project-1',
      hostingMode: 'EXTERNAL_LEGACY',
      stage: 'ANALYSIS_REVIEW',
      status: 'ACTIVE',
      version: 4,
      stateHash: 'sha256:state',
      activeCycleId: 'cycle-1',
      activeRevisionIdsJson: JSON.stringify({ analysis: 'analysis-r2', ignored: 3 }),
      analysisReviewHash: 'sha256:review',
      unresolvedQuestionIdsJson: JSON.stringify(['question-1', false]),
      blockers: [
        {
          id: 'blocker-1',
          reasonCode: 'QUESTION_REQUIRED',
          summary: 'Answer the payment question.',
          responsibleActor: 'USER',
          requiredResolution: 'Provide the accepted payment methods.',
        },
      ],
      workItems: [
        {
          id: 'work-1',
          role: 'REQUIREMENT_ANALYZER',
          status: 'WAITING_FOR_INPUT',
          updatedAt: new Date('2026-09-07T00:00:00.000Z'),
        },
      ],
    })

    await expect(
      getQualityJourneyStatusSnapshot({ journeyId: 'journey-1', targetProjectId: 'project-1' }),
    ).resolves.toMatchObject({
      journeyId: 'journey-1',
      closed: false,
      lifecycle: {
        activeRevisionIds: { analysis: 'analysis-r2' },
        analysisReviewHash: 'sha256:review',
        stateHash: 'sha256:state',
        version: 4,
      },
      attention: {
        unresolvedQuestionCount: 1,
        activeBlockers: [expect.objectContaining({ id: 'blocker-1', responsibleActor: 'USER' })],
        activeWork: [expect.objectContaining({ id: 'work-1', updatedAt: '2026-09-07T00:00:00.000Z' })],
      },
    })
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'journey-1', targetProjectId: 'project-1' } }),
    )
    expect(mocks.findFirst.mock.calls[0][0].select).not.toHaveProperty('targetProject')
  })

  it('reports a shared provider hold for an unclaimed Analyzer without exposing prior dispatch data', async () => {
    mocks.workerAvailability.mockResolvedValue('RECONCILIATION')
    mocks.findFirst.mockResolvedValue({
      id: 'journey-1',
      targetProjectId: 'project-1',
      stage: 'ANALYSIS',
      status: 'ACTIVE',
      hostingMode: 'APP_SERVER_LOCAL_V1',
      currentCoordinatorSessionId: 'session-1',
      activeCycleId: 'cycle-1',
      activeWorkItemIdsJson: '["work-1"]',
      version: 1,
      stateHash: 'sha256:state',
      activeRevisionIdsJson: '{}',
      unresolvedQuestionIdsJson: '[]',
      blockers: [],
      executionConsents: [],
      providerRuns: [],
      workItems: [
        {
          id: 'work-1',
          cycleId: 'cycle-1',
          role: 'REQUIREMENT_ANALYZER',
          status: 'ELIGIBLE',
          currentAttempt: 0,
          attempts: [],
          updatedAt: new Date('2026-11-29T08:00:00Z'),
        },
      ],
    })
    const scope = { journeyId: 'journey-1', targetProjectId: 'project-1' }
    const blocked = await getQualityJourneyStatusSnapshot(scope)
    expect(blocked).toMatchObject({
      runtimeStatus: 'QUEUED',
      activity: null,
      attention: { providerReconciliationRequired: true },
    })
    expect(JSON.stringify(blocked)).not.toContain('HISTORICAL_PROVIDER_DISPATCH')

    mocks.workerAvailability.mockResolvedValue('CAPACITY')
    expect((await getQualityJourneyStatusSnapshot(scope)).attention).toMatchObject({
      managedWorkerCapacityReached: true,
    })
    mocks.workerAvailability.mockResolvedValue('READY')
    expect((await getQualityJourneyStatusSnapshot(scope)).attention).not.toHaveProperty(
      'providerReconciliationRequired',
    )
  })

  it('fails closed when the journey does not belong to the requested project', async () => {
    mocks.findFirst.mockResolvedValue(null)
    await expect(
      getQualityJourneyStatusSnapshot({ journeyId: 'journey-1', targetProjectId: 'other-project' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  const future = new Date('2099-01-01')
  const expired = new Date('2000-01-01')
  const item = {
    id: 'work-1',
    cycleId: 'cycle-1',
    currentAttempt: 1,
    role: 'REQUIREMENT_ANALYZER',
    status: 'IN_PROGRESS',
    updatedAt: expired,
    attempts: [],
  }
  const run = {
    status: 'ACKNOWLEDGED',
    sessionId: 'session-1',
    unresolvedRetentionAt: future,
    attempt: { attempt: 1, status: 'IN_PROGRESS', leaseExpiresAt: future, workItem: item },
    intents: [{ acknowledgedAt: expired, acknowledgementDueAt: future, turnDueAt: future }],
    threadId: 'private-provider-thread',
    policyJson: 'private-provider-policy',
  }

  it.each([
    [
      'local native dispatch within its lease',
      {
        workItems: [
          {
            ...item,
            attempts: [
              {
                attempt: 1,
                status: 'IN_PROGRESS',
                leaseExpiresAt: future,
                dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS',
                dispatchStartedAt: expired,
                failureJson: '{"state":"UNKNOWN","reason":"LOCAL_CODEX_DISPATCH_CONSUMED"}',
              },
            ],
          },
        ],
      },
      'RUNNING',
    ],
    [
      'local consumed failure before lease expiry',
      {
        workItems: [
          {
            ...item,
            attempts: [
              {
                attempt: 1,
                status: 'IN_PROGRESS',
                leaseExpiresAt: future,
                dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS',
                dispatchStartedAt: expired,
                failureJson: '{"state":"UNKNOWN","stage":"NATIVE_SEND"}',
              },
            ],
          },
        ],
      },
      'RECOVERY',
    ],
    ['eligible work', { workItems: [{ ...item, status: 'ELIGIBLE' }] }, 'QUEUED'],
    ['acknowledgement pending within its window', { providerRuns: [{ ...run, status: 'UNKNOWN' }] }, 'QUEUED'],
    ['current acknowledged work', { providerRuns: [run] }, 'RUNNING'],
    ['structured input', { unresolvedQuestionIdsJson: '["question-1"]' }, 'WAITING'],
    ['canonical review', { stage: 'ANALYSIS_REVIEW' }, 'WAITING'],
    ['execution consent', { executionConsents: [{ id: 'consent-1' }] }, 'WAITING'],
    ['durable blocker', { blockers: [{ id: 'blocker-1' }] }, 'BLOCKED'],
    ['paused lifecycle', { status: 'PAUSED', providerRuns: [run] }, 'RECOVERY'],
    ['fenced session', { providerRuns: [{ ...run, sessionId: 'old-session' }] }, 'RECOVERY'],
    [
      'overdue acknowledgement',
      {
        providerRuns: [{ ...run, status: 'UNKNOWN', intents: [{ acknowledgementDueAt: expired }] }],
      },
      'RECOVERY',
    ],
    [
      'overdue acknowledged turn',
      { providerRuns: [{ ...run, intents: [{ ...run.intents[0], turnDueAt: expired }] }] },
      'RECOVERY',
    ],
    [
      'late acknowledgement with time left on the turn',
      {
        providerRuns: [{ ...run, intents: [{ ...run.intents[0], acknowledgementDueAt: expired }] }],
      },
      'RECOVERY',
    ],
    ['expired unresolved retention', { providerRuns: [{ ...run, unresolvedRetentionAt: expired }] }, 'RECOVERY'],
    [
      'reissued Analysis with an unreconciled completed predecessor',
      {
        providerRuns: [
          {
            ...run,
            attempt: { ...run.attempt, status: 'COMPLETED', workItem: { ...item, status: 'ELIGIBLE' } },
          },
        ],
      },
      'RECOVERY',
    ],
    [
      'reissued Analysis with a reconciled completed predecessor',
      {
        workItems: [
          {
            ...item,
            status: 'ELIGIBLE',
            attempts: [
              {
                attempt: 1,
                status: 'COMPLETED',
                leaseExpiresAt: expired,
                providerRun: { status: 'NONSTART_RECONCILED' },
              },
            ],
          },
        ],
      },
      'QUEUED',
    ],
    [
      'physical completion without acceptance',
      {
        workItems: [
          {
            ...item,
            attempts: [
              {
                attempt: 1,
                status: 'IN_PROGRESS',
                leaseExpiresAt: future,
                providerRun: { status: 'TERMINAL_RECONCILED' },
              },
            ],
          },
        ],
      },
      'RECOVERY',
    ],
    [
      'review after a reconciled and superseded Analysis failure',
      {
        stage: 'ANALYSIS_REVIEW',
        activeWorkItemIdsJson: '[]',
        workItems: [
          {
            ...item,
            status: 'SUPERSEDED',
            attempts: [
              {
                attempt: 1,
                status: 'FAILED',
                leaseExpiresAt: expired,
                dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS',
                completedAt: expired,
                dispatchReservedAt: null,
                dispatchStartedAt: null,
                failureJson: '{"stage":"CANONICAL_SUBMISSION"}',
              },
            ],
          },
        ],
      },
      'WAITING',
    ],
    ['prior cycle work without active effects', { workItems: [{ ...item, cycleId: 'old-cycle' }] }, 'UNOBSERVED'],
    ['unresolved hosting ownership', { hostingMode: 'LEGACY_UNRESOLVED' }, 'RECOVERY'],
    ['external hosting', { hostingMode: 'EXTERNAL_LEGACY', providerRuns: [run] }, null],
    ['closed journey', { stage: 'CLOSED', providerRuns: [run] }, null],
  ])('projects %s as %s using scoped Appraise records', async (_case, overrides, expected) => {
    mocks.findFirst.mockResolvedValue({
      id: 'journey-1',
      targetProjectId: 'project-1',
      hostingMode: 'APP_SERVER_LOCAL_V1',
      currentCoordinatorSessionId: 'session-1',
      stage: 'ANALYSIS',
      status: 'ACTIVE',
      version: 4,
      stateHash: 'sha256:state',
      activeCycleId: 'cycle-1',
      activeRevisionIdsJson: '{}',
      unresolvedQuestionIdsJson: '[]',
      blockers: [],
      workItems: [],
      providerRuns: [],
      executionConsents: [],
      ...overrides,
    })
    const snapshot = await getQualityJourneyStatusSnapshot({ journeyId: 'journey-1', targetProjectId: 'project-1' })
    expect(snapshot.runtimeStatus).toBe(expected)
    expect(snapshot.lifecycle).toMatchObject({ version: 4, stateHash: 'sha256:state' })
    expect(JSON.stringify(snapshot)).not.toContain('private-provider')
    expect(snapshot).not.toHaveProperty('providerRuns')
    expect(mocks.findFirst.mock.calls[0][0].select.providerRuns).toMatchObject({
      where: { targetProjectId: 'project-1' },
      select: { intents: { where: { sendBoundaryId: { not: null }, reconciledAt: null } } },
    })
  })

  it('projects readiness only when the completed Automator has a capsule for every exact approved revision', async () => {
    const ref = { kind: 'SCENARIO_REVISION', revisionId: 'approved', contentHash: 'approved-hash' }
    const automation = {
      id: 'journey-1',
      targetProjectId: 'project-1',
      stage: 'AUTOMATION',
      status: 'ACTIVE',
      hostingMode: 'APP_SERVER_LOCAL_V1',
      activeCycleId: 'cycle-1',
      activeWorkItemIdsJson: '[]',
      activeRevisionIdsJson: '{}',
      unresolvedQuestionIdsJson: '[]',
      blockers: [],
      executionConsents: [],
      providerRuns: [],
      workItems: [
        {
          ...item,
          role: 'AUTOMATOR',
          status: 'COMPLETED',
          inputHash: 'frozen',
          inputArtifactRefsJson: JSON.stringify([ref]),
        },
      ],
    }
    const receipt = {
      cycleId: 'cycle-1',
      workItemId: item.id,
      inputHash: 'frozen',
      scenarioRevisionId: ref.revisionId,
      scenarioContentHash: ref.contentHash,
      verifiedPreparedIntent: true,
    }
    const scope = { journeyId: automation.id, targetProjectId: automation.targetProjectId }
    mocks.findFirst.mockResolvedValueOnce({
      ...automation,
      automationMaterializations: [{ ...receipt, inputHash: 'old' }],
    })
    expect((await getQualityJourneyStatusSnapshot(scope)).presentation?.preparationReady).toBe(false)
    mocks.findFirst.mockResolvedValueOnce({ ...automation, automationMaterializations: [receipt] })
    expect((await getQualityJourneyStatusSnapshot(scope)).presentation).toEqual({
      stageLabel: 'Test preparation',
      statusLabel: 'Ready to run',
      compactLabel: 'Test preparation · Ready to run',
      preparationReady: true,
    })
  })

  it('exposes only current-generation active-cycle local activity, using the dispatch timestamp', async () => {
    const attempt = {
      id: 'local-attempt',
      attempt: 1,
      status: 'COMPLETED',
      leaseExpiresAt: expired,
      startedAt: expired,
      dispatchStartedAt: null,
      dispatchReservedAt: null,
      completedAt: expired,
      dispatchAdapterId: 'APP_SERVER_LOCAL_V1_ANALYSIS',
      failureJson: null,
      sessionBinding: { sessionId: 'session-1', coordinatorGeneration: 2 },
    }
    const record = {
      id: 'journey-1',
      targetProjectId: 'project-1',
      hostingMode: 'APP_SERVER_LOCAL_V1',
      currentCoordinatorSessionId: 'session-1',
      currentCoordinatorSession: { generation: 2 },
      stage: 'ANALYSIS_REVIEW',
      status: 'ACTIVE',
      version: 4,
      stateHash: 'sha256:state',
      activeCycleId: 'cycle-1',
      activeWorkItemIdsJson: '["work-1"]',
      activeRevisionIdsJson: '{}',
      unresolvedQuestionIdsJson: '[]',
      blockers: [],
      providerRuns: [],
      executionConsents: [],
      workItems: [{ ...item, status: 'COMPLETED', attempts: [attempt] }],
    }
    const scope = { journeyId: 'journey-1', targetProjectId: 'project-1' }
    const worker = { ...scope, attemptId: attempt.id }
    recordAppManagedWorkerProgress(worker, 'TURN_STARTED')
    recordAppManagedWorkerProgress(worker, 'TURN_STARTED')
    recordAppManagedWorkerProgress({ ...worker, targetProjectId: 'other-project' }, 'RESPONSE_STARTED')
    const commentary = { kind: 'COMMENTARY', text: 'I’m checking the checkout requirements.' } as const
    recordAppManagedWorkerProgress(worker, commentary)
    recordAppManagedWorkerProgress(worker, commentary)
    recordAppManagedWorkerProgress(worker, { kind: 'COMMENTARY', text: 'x'.repeat(481) })
    recordAppManagedWorkerProgress(
      { ...worker, targetProjectId: 'other-project' },
      { ...commentary, text: 'Other project' },
    )
    recordAppManagedWorkerProgress({ ...worker, attemptId: 'other-attempt' }, { ...commentary, text: 'Other attempt' })
    recordAppManagedWorkerProgress({ ...worker, journeyId: 'other-journey' }, { ...commentary, text: 'Other Journey' })
    mocks.findFirst.mockResolvedValue(record)
    const snapshot = await getQualityJourneyStatusSnapshot(scope)
    expect(snapshot.activity).toMatchObject({ id: 'local-attempt', running: false, needsRecovery: false })
    expect(snapshot.agentProgress).toEqual({
      attemptId: attempt.id,
      role: item.role,
      active: false,
      stage: 'ANALYSIS',
      events: ['ASSIGNMENT_PREPARED', 'TURN_STARTED', 'RESULT_RECORDED'],
      messages: [commentary.text],
    })
    expect(snapshot.runtimeStatus).toBe('WAITING')
    expect(snapshot.attention.activeWork).toEqual([])
    expect(JSON.stringify(snapshot)).not.toContain('failureJson')
    mocks.findFirst.mockResolvedValue({
      ...record,
      stage: 'ANALYSIS',
      workItems: [
        {
          ...item,
          attempts: [
            {
              ...attempt,
              status: 'IN_PROGRESS',
              completedAt: null,
              leaseExpiresAt: expired,
              failureJson: JSON.stringify({
                stage: 'CANONICAL_SUBMISSION',
                rejection: {
                  kind: 'CANONICAL',
                  code: 'CONFLICT',
                  message: 'Analysis charter does not trace supplied intake fields: environmentIds.',
                },
              }),
            },
          ],
        },
      ],
    })
    const rejected = await getQualityJourneyStatusSnapshot(scope)
    expect(rejected.activity).toMatchObject({
      criteriaSubmissionInterrupted: true,
      criteriaSubmissionRejection: 'MISSING_INTAKE_TRACE',
    })
    expect(JSON.stringify(rejected)).not.toContain('Analysis charter does not trace')
    const observed = { kind: 'INSPECTING', at: new Date().toISOString(), path: '/checkout' }
    mocks.findFirst.mockResolvedValue({
      ...record,
      stage: 'ANALYSIS',
      workItems: [
        {
          ...item,
          attempts: [
            {
              ...attempt,
              status: 'IN_PROGRESS',
              leaseExpiresAt: future,
              completedAt: null,
              dispatchStartedAt: expired,
              failureJson: JSON.stringify({ activity: observed }),
            },
          ],
        },
      ],
    })
    expect(
      (await getQualityJourneyStatusSnapshot({ journeyId: 'journey-1', targetProjectId: 'project-1' })).activity,
    ).toMatchObject({ running: true, phase: observed })
    mocks.findFirst.mockResolvedValue({ ...record, activeWorkItemIdsJson: '[]' })
    expect((await getQualityJourneyStatusSnapshot(scope)).agentProgress?.events).toContain('RESULT_RECORDED')
    mocks.findFirst.mockResolvedValue({ ...record, currentCoordinatorSession: { generation: 3 } })
    expect(await getQualityJourneyStatusSnapshot(scope)).not.toHaveProperty('agentProgress')
  })
})
