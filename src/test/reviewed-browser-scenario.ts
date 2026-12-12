import type { PrismaClient } from '@prisma/client'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { hashQualityJourneyExecutionValue } from '@/lib/quality-journey'
import {
  scenarioBehavioralIntentHash,
  scenarioEnrichmentHash,
  scenarioLayoutHash,
} from '@/lib/quality-journey/scenario-contracts'

export async function seedReviewedBrowserScenario(
  db: PrismaClient,
  id: (name: string) => string,
  portfolioRevisionId: string,
  locatorId: string,
  harmless: boolean,
) {
  const reviewedIntent = {
    title: 'Synthetic browser step',
    narrative: 'Exercise a prepared browser step against an inert target.',
    exploratoryRationale: 'Disposable execution fixture.',
    expectedSignals: [harmless ? 'Element is visible' : 'Click performed'],
    steps: [
      {
        stepId: id('source-step'),
        action: `${harmless ? 'Assert visible' : 'Click'} locator ${locatorId}`,
        expected: harmless ? 'Element is visible' : 'Click performed',
      },
    ],
  }
  const reviewedEnrichment = { observationIds: [id('observation')], resourceAssumptionIds: [], feasibilityNotes: [] }
  const reviewedLayout = { x: 0, y: 0, sequence: 0 }
  const reviewedScenario = {
    stableScenarioId: id('stable-scenario'),
    scenarioRevisionId: id('scenario-version'),
    behavioralIntent: reviewedIntent,
    enrichment: reviewedEnrichment,
    layout: reviewedLayout,
  }
  const reviewedDecisionHash = hashQualityJourneyExecutionValue({
    scenarioRevisionId: reviewedScenario.scenarioRevisionId,
    decision: 'APPROVED',
    feedback: null,
  })
  const scenario = await db.qualityJourneyScenarioRevision.create({
    data: {
      id: id('scenario-record'),
      portfolioRevisionId,
      stableScenarioId: reviewedScenario.stableScenarioId,
      scenarioRevisionId: reviewedScenario.scenarioRevisionId,
      behavioralIntentJson: json(reviewedIntent),
      behavioralIntentHash: scenarioBehavioralIntentHash(reviewedIntent),
      enrichmentJson: json(reviewedEnrichment),
      enrichmentHash: scenarioEnrichmentHash(reviewedEnrichment),
      layoutJson: json(reviewedLayout),
      layoutHash: scenarioLayoutHash(reviewedLayout),
      contentHash: hashQualityJourneyExecutionValue(reviewedScenario),
    },
  })
  const decision = await db.qualityJourneyScenarioDecision.create({
    data: {
      id: id('scenario-decision'),
      portfolioRevisionId,
      scenarioRevisionId: scenario.scenarioRevisionId,
      decision: 'APPROVED',
      actor: 'USER',
      idempotencyKey: id('approve'),
      requestHash: reviewedDecisionHash,
      contentHash: reviewedDecisionHash,
    },
  })
  return { scenario, decision }
}
