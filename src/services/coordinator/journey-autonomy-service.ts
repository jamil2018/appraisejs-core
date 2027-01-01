import { readReviewPlacement } from './reviewed-placement'
import type { Prisma, PrismaClient, QualityJourney } from '@prisma/client'

import prisma from '@/config/db-config'
import { journeyAutonomyOptions, readJourneyAutonomy, type JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { coverageSections, scenarioGaps } from '@/lib/quality-journey/scenario-clarification'
import { approveConversationAnalysis } from '@/services/conversation/conversation-analysis-review'
import {
  approveConversationExecution,
  readConversationExecution,
  requestConversationExecution,
} from '@/services/conversation/conversation-execution-service'
import { approveConversationScenarios } from '@/services/conversation/conversation-scenario-review'
import { appendJourneyNote, openJourneyConversation } from '@/services/conversation/journey-conversation-thread-storage'
import { ServiceError } from '@/services/shared/errors'

import { currentBrowserPreview } from './analysis-browser-grant'
import { readCriteriaCheck } from './journey-design-preflight'
import { getQualityJourneyAnalysisDiscoverySetup } from './quality-journey-managed-discovery-setup'
import { matchesInitialPreparedScenarios } from './quality-journey-prepared-selection'

type Scope = { journeyId: string; targetProjectId: string }
export type AutonomousStep = 'APPROVE_CRITERIA' | 'APPROVE_SCENARIOS' | 'START_RUN'

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

/** The criteria review a person could approve as it stands. Anything Appraise can't check waits for them. */
async function criteriaReady(journey: QualityJourney, tx: Prisma.TransactionClient) {
  const scope = { journeyId: journey.id, targetProjectId: journey.targetProjectId }
  const { analysis: revisionId } = JSON.parse(journey.activeRevisionIdsJson) as { analysis?: string }
  if (!revisionId || !journey.analysisReviewHash) return
  const setup = await getQualityJourneyAnalysisDiscoverySetup(scope, tx)
  if (!setup.ready || (await readCriteriaCheck(tx, scope))?.unsupported.length) return
  return {
    ...scope,
    revisionId,
    reviewHash: journey.analysisReviewHash,
    stateHash: journey.stateHash,
    ...(setup.suggestedTargetUrl ? { discoveryTargetUrl: setup.suggestedTargetUrl } : {}),
  }
}

/** The scenarios waiting for a decision, unless one has an open question or a comment a person marked as blocking. */
async function scenariosReady(journey: QualityJourney, tx: Prisma.TransactionClient) {
  const portfolio = await tx.qualityJourneyScenarioPortfolioRevision.findFirst({
    where: { id: journey.activeScenarioPortfolioRevisionId ?? '', journeyId: journey.id },
    include: {
      scenarios: { include: { decisions: true } },
      comments: { where: { blocking: true, disposition: 'OPEN' } },
    },
  })
  if (!portfolio?.reviewHash || portfolio.comments.length) return
  const pending = portfolio.scenarios.filter(scenario => !scenario.decisions.length)
  if (!pending.length) return
  if (coverageSections(portfolio.coverageRationale).questions.length) return
  if (portfolio.scenarios.some(scenario => scenarioGaps(scenario).blocked)) return
  const placement = await readReviewPlacement(
    tx,
    portfolio,
    journey.targetProjectId,
    journey.id,
    journey.stage,
    journey.hostingMode,
  )
  const reviewed = autonomousPlacement(placement)
  if (!reviewed) return
  return {
    ...reviewed,
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    portfolioId: portfolio.artifactId,
    portfolioRevisionId: portfolio.artifactRevisionId,
    portfolioHash: portfolio.contentHash,
    reviewHash: portfolio.reviewHash,
    stateHash: journey.stateHash,
    pendingScenarioRevisionIds: pending.map(scenario => scenario.scenarioRevisionId),
  }
}

function autonomousPlacement(placement: Awaited<ReturnType<typeof readReviewPlacement>>) {
  if (placement === undefined) return {}
  if (!placement || placement.conflict) return null
  // A choice spanning modules needs a person to confirm every destination.
  if (new Set(placement.groups.map(group => group.moduleId)).size > 1) return null
  return { placementHash: placement.hash }
}

/** The first run of the approved tests, in the environment the brief explored. Reruns stay with the person. */
async function runReady(journey: QualityJourney, tx: Prisma.TransactionClient) {
  const cycle = { journeyId: journey.id, targetProjectId: journey.targetProjectId, cycleId: journey.activeCycleId }
  if (await tx.qualityJourneyExecutionCycle.findFirst({ where: cycle, select: { id: true } })) return
  const prepared = await tx.qualityJourneyPreparedRuntimeCapsule.findMany({
    where: { ...cycle, status: 'PREPARED' },
    select: { materialization: { select: { scenarioRevisionId: true } } },
  })
  const scenarioIds = prepared.map(item => item.materialization.scenarioRevisionId)
  if (!(await matchesInitialPreparedScenarios(journey, scenarioIds, tx))) return
  const preview = await currentBrowserPreview(tx, { journeyId: journey.id, targetProjectId: journey.targetProjectId })
  return preview && { environmentId: preview.environmentId, count: scenarioIds.length }
}

/** What Appraise may decide for the person now. The caller has checked for blockers and unanswered questions. */
export async function readAutonomousStep(
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
): Promise<AutonomousStep | null> {
  if (readJourneyAutonomy(journey.autonomy) === 'ASK') return null
  if (journey.stage === 'ANALYSIS_REVIEW') return (await criteriaReady(journey, tx)) ? 'APPROVE_CRITERIA' : null
  if (journey.stage === 'SCENARIO_REVIEW') return (await scenariosReady(journey, tx)) ? 'APPROVE_SCENARIOS' : null
  if (journey.stage === 'AUTOMATION') return (await runReady(journey, tx)) ? 'START_RUN' : null
  return null
}

/** Reads the setting with the state it applies to, so turning the dial down stops a step that has not happened yet. */
async function currentJourney(input: Scope & { expectedStateHash: string }, tx: Prisma.TransactionClient) {
  const journey = await tx.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId, status: 'ACTIVE' },
  })
  const autonomy = readJourneyAutonomy(journey?.autonomy)
  if (journey?.stateHash !== input.expectedStateHash || autonomy === 'ASK') return
  return { journey, autonomy }
}

async function approve(
  input: Scope & { expectedStateHash: string },
  step: Exclude<AutonomousStep, 'START_RUN'>,
  client: PrismaClient,
) {
  return client.$transaction(async tx => {
    const current = await currentJourney(input, tx)
    if (!current) return
    const { journey, autonomy } = current
    // The decision's own id says that the setting made it, not a click.
    const decision = { conversationId: 'autonomy', key: input.expectedStateHash.slice(7) }
    if (step === 'APPROVE_CRITERIA') {
      const review = await criteriaReady(journey, tx)
      if (!review) return
      await approveConversationAnalysis(tx, { ...review, ...decision })
      return { autonomy, done: 'Criteria approved' }
    }
    const review = await scenariosReady(journey, tx)
    if (!review) return
    await approveConversationScenarios(tx, { ...review, ...decision })
    return { autonomy, done: `${plural(review.pendingScenarioRevisionIds.length, 'scenario')} approved` }
  })
}

async function startRun(input: Scope & { expectedStateHash: string }, client: PrismaClient) {
  const ready = await client.$transaction(async tx => {
    const current = await currentJourney(input, tx)
    const run = current && (await runReady(current.journey, tx))
    return run && { ...run, autonomy: current.autonomy }
  })
  if (!ready) return
  const scope = {
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    conversationId: await openJourneyConversation(input, client),
  }
  await requestConversationExecution(
    {
      ...scope,
      environmentId: ready.environmentId,
      browserEngine: 'CHROMIUM',
      expectedStateHash: input.expectedStateHash,
    },
    client,
  )
  const { permission } = await readConversationExecution(scope, client)
  if (!permission) return
  await approveConversationExecution(
    { ...scope, executionConsentId: permission.id, expectedScopeHash: permission.scopeHash },
    client,
  )
  return { autonomy: ready.autonomy, done: `${plural(ready.count, 'test')} started` }
}

function noteText(done: string, autonomy: JourneyAutonomy) {
  return `${done} without asking you. Autonomy is set to “${journeyAutonomyOptions[autonomy].label}”.`
}

/** Takes one step the way the person's own approval would. Returns false when it now needs the person. */
export async function takeAutonomousStep(
  input: Scope & { expectedStateHash: string },
  step: AutonomousStep,
  client: PrismaClient = prisma,
) {
  try {
    const taken = await (step === 'START_RUN' ? startRun(input, client) : approve(input, step, client))
    if (!taken) return false
    await appendJourneyNote(
      input,
      { key: `${input.journeyId}:${input.expectedStateHash}`, content: noteText(taken.done, taken.autonomy) },
      client,
    )
    return true
  } catch (error) {
    // The review stays open for the person, with the reason their own approval would show.
    if (error instanceof ServiceError) return false
    throw error
  }
}

/** Only a person's action in Appraise calls this. Agents have no way to raise a Journey's autonomy. */
export async function setJourneyAutonomy(
  { journeyId, targetProjectId, autonomy }: Scope & { autonomy: JourneyAutonomy },
  client: PrismaClient = prisma,
) {
  if (readJourneyAutonomy(autonomy) !== autonomy)
    throw new ServiceError('Native Journeys require explicit approval and run permission.', 'CONFLICT', 409)
  const changed = await client.qualityJourney.updateMany({
    where: { id: journeyId, targetProjectId, hostingMode: 'APP_SERVER_LOCAL_V1', stage: { not: 'CLOSED' } },
    data: { autonomy },
  })
  if (!changed.count) throw new ServiceError('This Journey can’t change its autonomy.', 'CONFLICT', 409)
}
