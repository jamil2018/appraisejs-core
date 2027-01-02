import type { Prisma } from '@prisma/client'
import {
  carriedDecisionHash,
  directDecisionHash,
  unchangedApprovalContext,
  unchangedScenarioContent,
} from '@/lib/quality-journey/scenario-approval'
import {
  scenarioBehavioralIntentHash,
  scenarioEnrichmentHash,
  scenarioLayoutHash,
  scenarioPortfolioSchema,
} from '@/lib/quality-journey/scenario-contracts'
import { hashRuntimeCapsuleValue as hash } from '@/lib/runtime-capsule/contracts'

const scenarioRevisionSchema = scenarioPortfolioSchema.shape.scenarios.element
type Prepared = Prisma.QualityJourneyPreparedRuntimeCapsuleGetPayload<{
  include: { materialization: { include: { scenarioRevision: true; portfolioRevision: true; decision: true } } }
}>
export function exactReviewedScenarioRevision(scenario: Prepared['materialization']['scenarioRevision']) {
  try {
    const exact = scenarioRevisionSchema.parse({
      stableScenarioId: scenario.stableScenarioId,
      scenarioRevisionId: scenario.scenarioRevisionId,
      behavioralIntent: JSON.parse(scenario.behavioralIntentJson),
      enrichment: JSON.parse(scenario.enrichmentJson),
      layout: JSON.parse(scenario.layoutJson),
    })
    return hash(exact) === scenario.contentHash &&
      scenarioBehavioralIntentHash(exact.behavioralIntent) === scenario.behavioralIntentHash &&
      scenarioEnrichmentHash(exact.enrichment) === scenario.enrichmentHash &&
      scenarioLayoutHash(exact.layout) === scenario.layoutHash
      ? exact
      : null
  } catch {
    return null
  }
}

export function automaticNativeDecision(key?: string) {
  return process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && key?.startsWith('chat-scenarios:autonomy:')
}

export function readApprovedScenario(prepared: Prepared) {
  const { materialization: material } = prepared
  const { scenarioRevision: scenario, portfolioRevision: portfolio, decision } = material
  const exact = exactReviewedScenarioRevision(scenario)
  if (!exact || automaticNativeDecision(decision.idempotencyKey)) return null
  if (hash(exact) !== material.scenarioContentHash || scenario.contentHash !== material.scenarioContentHash) return null
  if (
    !matches(portfolio, {
      targetProjectId: material.targetProjectId,
      journeyId: material.journeyId,
      id: material.portfolioRecordId,
      artifactRevisionId: material.portfolioRevisionId,
      contentHash: material.portfolioContentHash,
    }) ||
    scenario.portfolioRevisionId !== portfolio.id
  )
    return null

  const decisionHash = directDecisionHash(scenario.scenarioRevisionId, 'APPROVED', decision.feedback)
  if (
    !matches(decision, {
      portfolioRevisionId: portfolio.id,
      scenarioRevisionId: scenario.scenarioRevisionId,
      actor: 'USER',
      decision: 'APPROVED',
      carriedFromDecisionId: null,
      requestHash: decisionHash,
      contentHash: decisionHash,
    }) ||
    material.decisionHash !== decisionHash
  )
    return null

  return { exact, portfolio, decision }
}

function matches<T extends object>(actual: T, expected: Partial<T>) {
  return (Object.keys(expected) as Array<keyof T>).every(key => actual[key] === expected[key])
}

const includeDecision = { portfolioRevision: true, scenarioRevision: true } as const
type Approval = Prisma.QualityJourneyScenarioDecisionGetPayload<{ include: typeof includeDecision }>

/** Follow only the exact carry-forward operation allowed by the scenario service. */
export async function verifiedApprovalChain(
  tx: Prisma.TransactionClient,
  scope: { targetProjectId: string; journeyId: string },
  decisionId: string,
) {
  const seen = new Set<string>()
  let child: Approval | undefined
  let id: string | null = decisionId
  while (id && !seen.has(id)) {
    seen.add(id)
    const current: Approval | null = await tx.qualityJourneyScenarioDecision.findFirst({
      where: { id, portfolioRevision: { targetProjectId: scope.targetProjectId, journeyId: scope.journeyId } },
      include: includeDecision,
    })
    if (!current || automaticNativeDecision(current.idempotencyKey)) return false
    const scenario = current.scenarioRevision,
      portfolio = current.portfolioRevision
    if (
      current.decision !== 'APPROVED' ||
      scenario.portfolioRevisionId !== portfolio.id ||
      current.scenarioRevisionId !== scenario.scenarioRevisionId ||
      current.contentHash !== current.requestHash ||
      !exactReviewedScenarioRevision(scenario)
    )
      return false
    if (
      child &&
      (child.portfolioRevision.predecessorPortfolioRevisionId !== portfolio.id ||
        child.scenarioRevision.stableScenarioId !== scenario.stableScenarioId ||
        child.feedback !== current.feedback ||
        !unchangedApprovalContext(child.portfolioRevision, portfolio) ||
        !unchangedScenarioContent(child.scenarioRevision, scenario) ||
        child.contentHash !== carriedDecisionHash(current.id, child.scenarioRevision, portfolio))
    )
      return false
    if (current.actor === 'USER')
      return (
        !current.carriedFromDecisionId &&
        current.contentHash === directDecisionHash(scenario.scenarioRevisionId, 'APPROVED', current.feedback)
      )
    if (
      current.actor !== 'SYSTEM' ||
      !current.carriedFromDecisionId ||
      current.idempotencyKey !== 'carry-forward:' + current.carriedFromDecisionId
    )
      return false
    child = current
    id = current.carriedFromDecisionId
  }
  return false
}
