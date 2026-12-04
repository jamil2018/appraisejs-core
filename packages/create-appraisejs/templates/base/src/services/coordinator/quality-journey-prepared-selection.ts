import type { Prisma } from '@prisma/client'
import { qualityJourneyRemediationScope } from './quality-journey-remediation-scope'

/** The initial run covers every approved scenario in the active work or remediation scope. */
export async function matchesInitialPreparedScenarios(
  journey: {
    id: string
    targetProjectId: string
    activeCycleId: string
    activeScenarioPortfolioRevisionId: string | null
  },
  preparedScenarioIds: string[],
  tx: Prisma.TransactionClient,
) {
  if (!journey.activeScenarioPortfolioRevisionId || !preparedScenarioIds.length) return false
  const portfolio = await tx.qualityJourneyScenarioPortfolioRevision.findFirst({
    where: {
      id: journey.activeScenarioPortfolioRevisionId,
      targetProjectId: journey.targetProjectId,
      journeyId: journey.id,
    },
    select: {
      scenarios: { where: { decisions: { some: { decision: 'APPROVED' } } }, select: { scenarioRevisionId: true } },
    },
  })
  if (!portfolio) return false
  const remediation = await qualityJourneyRemediationScope(journey.id, journey.activeCycleId, tx)
  const approved = portfolio.scenarios
    .map(row => row.scenarioRevisionId)
    .filter(id => !remediation || remediation.scenarioRevisionIds.includes(id))
    .sort()
  const prepared = [...preparedScenarioIds].sort()
  return approved.length === prepared.length && approved.every((id, index) => id === prepared[index])
}
