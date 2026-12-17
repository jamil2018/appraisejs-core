import { parseQualityJourneyRequirement } from '../../src/lib/quality-journey/requirement-values'
import { seedPreDesignerHistory } from '../../src/test/migrated-test-database'
import { seedHistoricalJourney } from '../../src/test/historical-journey-fixture'
import { randomUUID } from 'node:crypto'
import prisma from '../../src/config/db-config'
import { hashQualityJourneyExecutionValue as hash } from '../../src/lib/quality-journey'
import {
  getQualityJourney,
  submitDurableQualityJourneyCommand,
} from '../../src/services/coordinator/quality-journey-service'
import { trustedHumanCoordinatorSession } from '../../src/services/coordinator/quality-journey-coordinator-session'
import {
  registerQualityJourneyCoordinatorSession,
  activateQualityJourneyCoordinatorSession,
} from '../../src/services/coordinator/quality-journey-session-service'
import { prepareAppManagedAnalysisTask } from '../../src/services/coordinator/app-managed-analysis-task'
import { appManagedAnalysisDefinitions } from '../../src/services/coordinator/app-managed-analysis-contract'
import { publishQualityJourneyAnalysis } from '../../src/services/coordinator/quality-journey-analysis-service'
import { appendConversationTurn } from '../../src/services/conversation/conversation-service'
import { ServiceError } from '../../src/services/shared/errors'

type FixtureQuestion = {
  questionId: string
  prompt: string
  rationale: string
  required: boolean
  suggestedAnswers?: string[]
}
async function startJourney(targetProjectId: string, historicalCheckout = false) {
  const requirement = {
    objective: historicalCheckout ? 'Check guest checkout and its order confirmation.' : 'Review checkout criteria',
  }
  const { journey } = await seedHistoricalJourney(
    {
      hostingMode: 'APP_SERVER_LOCAL_V1',
      targetProjectId,
      idempotencyKey: randomUUID(),
      requirement,
    },
    prisma,
  )
  // Only reconstruct the pre-design record at birth, before submitting its brief.
  if (historicalCheckout) await seedPreDesignerHistory(prisma, journey.journeyId)
  const suffix = randomUUID()
  const scope = { journeyId: journey.journeyId, targetProjectId }
  await submitDurableQualityJourneyCommand(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      ...scope,
      actor: 'USER',
      command: 'SUBMIT_REQUIREMENT',
      commandId: `brief-${suffix}`,
      idempotencyKey: `brief-${suffix}`,
      expectedStateHash: journey.stateHash,
      inputArtifactRefs: [],
      payload: {
        journeyRevisionId: journey.activeRevisionIds.journey,
        requirementHash: hash(requirement),
      },
    },
    prisma,
    trustedHumanCoordinatorSession,
  )
  const current = await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journey.journeyId } })
  const principalId = `appraise-local:${targetProjectId}`
  const registered = await registerQualityJourneyCoordinatorSession(
    { ...scope, ownerPrincipalId: principalId, hostKind: 'APP_SERVER_LOCAL_V1', idempotencyKey: suffix },
    prisma,
  )
  await activateQualityJourneyCoordinatorSession(
    {
      ...scope,
      coordinatorPrincipalId: principalId,
      coordinatorSessionId: registered.session.id,
      authority: trustedHumanCoordinatorSession,
      approvedBy: 'local-ui',
      requestId: suffix,
      expectedOwnershipVersion: current.ownershipVersion,
      expectedStateHash: current.stateHash,
    },
    prisma,
  )
  return journey.journeyId
}

type AnalysisFixtureInput = {
  targetProjectId: string
  questions: FixtureQuestion[]
  historicalCheckout?: boolean
  existing?: { journeyId: string }
  receiptOnly?: boolean | 'saved-heading'
  orderNumberPilot?: { journeyId: string; predecessorRevisionId: string } | true
  successor?: { journeyId: string; predecessorRevisionId: string }
}

async function seed({
  targetProjectId,
  questions,
  existing,
  historicalCheckout,
  orderNumberPilot,
  receiptOnly,
  successor: answered,
}: AnalysisFixtureInput) {
  const successor = answered ?? (typeof orderNumberPilot === 'object' ? orderNumberPilot : undefined)
  const journeyId =
    successor?.journeyId ?? existing?.journeyId ?? (await startJourney(targetProjectId, historicalCheckout))
  const scope = { journeyId, targetProjectId }
  let { journey } = await getQualityJourney(scope, prisma)
  if (existing && !journey.currentCoordinatorSessionId) {
    if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || journey.stage !== 'ANALYSIS')
      throw new Error('Existing checkout Analysis requires the UI-created local Journey in Analysis.')
    const principalId = `appraise-local:${targetProjectId}`
    const requestId = randomUUID()
    const registered = await registerQualityJourneyCoordinatorSession(
      { ...scope, ownerPrincipalId: principalId, hostKind: 'APP_SERVER_LOCAL_V1', idempotencyKey: requestId },
      prisma,
    )
    await activateQualityJourneyCoordinatorSession(
      {
        ...scope,
        coordinatorPrincipalId: principalId,
        coordinatorSessionId: registered.session.id,
        authority: trustedHumanCoordinatorSession,
        approvedBy: 'local-ui',
        requestId,
        expectedOwnershipVersion: journey.ownershipVersion,
        expectedStateHash: journey.stateHash,
      },
      prisma,
    )
    ;({ journey } = await getQualityJourney(scope, prisma))
  }
  const session = await prisma.qualityJourneyCoordinatorSession.findUniqueOrThrow({
    where: { id: journey.currentCoordinatorSessionId! },
  })
  const principalId = session.ownerPrincipalId
  const suffix = randomUUID()
  const owner = {
    ...scope,
    coordinatorPrincipalId: principalId,
    coordinatorSessionId: session.id,
    coordinatorGeneration: session.generation!,
  }
  const task = await prepareAppManagedAnalysisTask(
    {
      ...owner,
      principal: { principalId, assurance: 'PROJECT_CREDENTIAL_ONLY' },
      assignmentSecret: `fixture-secret-${suffix}`,
      idempotencyKey: suffix,
    },
    { client: prisma, canonicalDefinitions: appManagedAnalysisDefinitions },
  )
  const artifactId = `charter-${suffix}`
  const revisionId = `analysis-${suffix}`
  const confirmationSignal = orderNumberPilot && !successor ? 'The confirmation page is shown' : 'An order ID is shown'
  const itemSignal = 'Only the selected item is purchased'
  const recordedAnswers = answered
    ? await prisma.qualityJourneyAnalysisAnswer.findMany({
        where: { journeyId, question: { analysisRevisionId: answered.predecessorRevisionId } },
        select: { answerId: true, artifact: { select: { artifactJson: true } } },
      })
    : []
  const receiptSignal =
    receiptOnly === 'saved-heading'
      ? 'The saved Receipt heading is visible and contains LOCAL-123'
      : 'An order ID is shown'
  const revision = await prisma.qualityJourneyRevision.findFirstOrThrow({
    where: { journeyId, id: journey.activeRevisionIds.journey },
    select: { contentJson: true },
  })
  const intake = parseQualityJourneyRequirement(JSON.parse(revision.contentJson))
  const sourceRefs = ['intake.objective']
  if (intake.environmentIds !== undefined) sourceRefs.push('intake.environmentIds')
  const charter = {
    charterId: artifactId,
    analysisRevisionId: revisionId,
    cycleId: journey.activeCycleId,
    requirementRevisionId: journey.activeRevisionIds.journey,
    ...(receiptOnly
      ? {
          objectives: ['Verify the preseeded guest checkout receipt without submitting an order.'],
          scope: {
            included: [
              'Read an existing guest checkout receipt',
              ...(receiptOnly === 'saved-heading' ? ['Use the saved Receipt heading in M10 checkout'] : []),
            ],
            excluded: ['Order submission', 'Refunds'],
          },
          actors: ['Shopper'],
          requirements: [
            {
              requirementId: 'REQ-CHECKOUT',
              statement: 'A shopper can read an existing receipt.',
              sourceRefs,
            },
          ],
          obligations: [
            {
              obligationId: 'AC-CONFIRM',
              requirementId: 'REQ-CHECKOUT',
              statement: 'The existing receipt shows order number LOCAL-123.',
              acceptanceSignals: [receiptSignal],
            },
          ],
          constraints: ['Read only. Do not submit an order.'],
          assumptions: ['A synthetic receipt already exists'],
          risks: ['The receipt may be missing'],
          acceptanceSignals: [receiptSignal],
        }
      : {
          objectives: ['Checkout works'],
          scope: {
            included: [
              'Guest checkout',
              ...recordedAnswers.map(row => JSON.parse(row.artifact.artifactJson).answer as string),
            ],
            excluded: ['Refunds'],
          },
          actors: ['Shopper'],
          requirements: [
            {
              requirementId: 'REQ-CHECKOUT',
              statement: 'A shopper submits an order.',
              sourceRefs,
            },
          ],
          obligations: [
            {
              obligationId: 'AC-CONFIRM',
              requirementId: 'REQ-CHECKOUT',
              statement:
                orderNumberPilot && successor
                  ? 'The order confirmation includes an order number.'
                  : 'An order confirmation appears.',
              acceptanceSignals: [confirmationSignal],
            },
            ...(orderNumberPilot
              ? [
                  {
                    obligationId: 'AC-ITEM',
                    requirementId: 'REQ-CHECKOUT',
                    statement: 'The selected item is purchased.',
                    acceptanceSignals: [itemSignal],
                  },
                ]
              : []),
          ],
          constraints: ['No production payments'],
          assumptions: ['A test account exists'],
          risks: ['Duplicate submission'],
          acceptanceSignals: orderNumberPilot ? [confirmationSignal, itemSignal] : [confirmationSignal],
        }),
    retiredRequirementIds: [],
    questions,
    resolvedQuestionAnswerIds: recordedAnswers.map(row => row.answerId),
  }
  try {
    const submitted = await task.delivery.invoke({
      toolName: 'quality_journey_analysis_submit',
      arguments: {
        idempotencyKey: task.submissionIdempotencyKey,
        charter,
        ...(successor ? { predecessorAnalysisRevisionId: successor.predecessorRevisionId } : {}),
      },
      callId: `submit-${suffix}`,
    })
    if (!submitted.receipt.accepted) throw new Error('Fixture Analysis did not receive canonical acceptance.')
  } finally {
    task.delivery.fence()
  }
  const analysis = await prisma.qualityJourneyAnalysisRevision.findUniqueOrThrow({ where: { id: revisionId } })
  const analysisState = (await getQualityJourney(scope, prisma)).journey
  if (!questions.some(question => question.required)) {
    await publishQualityJourneyAnalysis(
      {
        schemaVersion: 'appraise.quality-journey/v1',
        ...scope,
        actor: 'RUNNER',
        command: 'PUBLISH_ANALYSIS',
        commandId: `publish-${suffix}`,
        idempotencyKey: `publish-${suffix}`,
        expectedStateHash: analysisState.stateHash,
        inputArtifactRefs: [
          { kind: 'ANALYSIS_CHARTER_REVISION', artifactId, revisionId, contentHash: analysis.contentHash },
        ],
        payload: { artifactRevisionId: revisionId, artifactHash: analysis.contentHash },
      },
      prisma,
      owner,
    )
  }
  return { targetProjectId, journey: { journeyId: journey.journeyId }, revisionId }
}

const input = JSON.parse(process.argv[2] ?? '{}') as
  | AnalysisFixtureInput
  | {
      approvalProbes: Parameters<typeof appendConversationTurn>[0][]
    }
if (!process.env.DATABASE_URL || process.env.DATABASE_URL.includes('project.db'))
  throw new Error('Fixture requires the disposable browser database.')
async function probeApproval(request: Parameters<typeof appendConversationTurn>[0]) {
  try {
    const turn = await appendConversationTurn(request, prisma)
    return { outcome: 'COMMITTED', replayed: turn.replayed }
  } catch (error) {
    if (error instanceof ServiceError) return { outcome: error.code }
    throw error
  }
}

async function runFixture() {
  if (!('approvalProbes' in input)) return seed(input)
  const outcomes = []
  for (const request of input.approvalProbes) outcomes.push(await probeApproval(request))
  return outcomes
}

void runFixture()
  .then(result => {
    process.stdout.write(`APPRAISE_E2E_FIXTURE=${JSON.stringify(result)}\n`)
  })
  .finally(() => prisma.$disconnect())
