import prisma from '@/config/db-config'
import { reviewedPlacements } from '@/lib/quality-journey/journey-suite-grouping'
import { hashResourceResolutionBundle, resourceResolutionBundleSchema } from '@/lib/quality-journey/discovery-contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import type { getQualityJourneyScenarioPortfolio } from '@/services/coordinator/quality-journey-scenario-service'

type Portfolio = Awaited<ReturnType<typeof getQualityJourneyScenarioPortfolio>>['portfolio']

export async function readReviewPlacement(
  portfolio: Portfolio | undefined,
  targetProjectId: string,
  journeyId: string,
  stage: string,
  hostingMode: string | null | undefined,
) {
  if (!portfolio || stage !== 'SCENARIO_REVIEW' || hostingMode !== 'APP_SERVER_LOCAL_V1') return undefined
  if (!portfolio.discoveryRevisionId) return null
  const discovery = await prisma.qualityJourneyDiscoveryRevision.findFirst({
    where: {
      id: portfolio.discoveryRevisionId,
      targetProjectId,
      journeyId,
      status: 'COMPLETED',
      completionHash: portfolio.discoveryCompletionHash,
    },
    select: { resourceResolutionJson: true, resourceResolutionHash: true, resourceScopeJson: true },
  })
  if (!discovery?.resourceResolutionJson) return null
  const resolution = resourceResolutionBundleSchema.parse(JSON.parse(discovery.resourceResolutionJson))
  if (hashResourceResolutionBundle(resolution) !== discovery.resourceResolutionHash) return null
  const rows = portfolio.scenarios.filter(row => !row.decisions.some(decision => decision.decision === 'REJECTED'))
  const plan = reviewedPlacements(rows, resolution)
  if (!plan) return null
  const frozen = JSON.parse(discovery.resourceScopeJson) as { resources: Array<{ id: string; contentHash: string }> }
  const modules = await prisma.module.findMany({
    where: { targetProjectId, archivedAt: null, id: { in: plan.map(group => group.moduleId) } },
    select: { id: true, name: true, updatedAt: true },
  })
  if (
    modules.some(
      row => !frozen.resources.some(r => r.id === 'module:' + row.id && r.contentHash === hashCanonical(row)),
    )
  )
    return null
  const titles = new Map(
    rows.map(row => [row.scenarioRevisionId, (JSON.parse(row.behavioralIntentJson) as { title: string }).title]),
  )
  return plan.map(group => ({
    module: modules.find(row => row.id === group.moduleId)?.name,
    moduleId: group.moduleId,
    suite: group.name,
    titles: group.scenarioRevisionIds.map(id => titles.get(id)),
  }))
}

export function ReviewPlacement({ plan }: { plan: Awaited<ReturnType<typeof readReviewPlacement>> }) {
  if (!plan || plan.some(group => !group.module))
    return <p role="alert">The destination could not be verified. Request a revision before approving.</p>
  return (
    <section aria-label="Proposed test placement" className="mb-3 space-y-2 rounded-xl border p-4 text-sm">
      <h3 className="font-medium">Proposed test placement</h3>
      <p className="text-muted-foreground">
        Approval includes placement for these scenarios. Preparation reuses an exact saved group or creates a new suite
        for the approved members. Request a revision to change placement.
      </p>
      {plan.map(group => (
        <div key={group.moduleId + ':' + group.suite} className="break-words">
          <p className="font-medium">
            {group.module} / {group.suite}
          </p>
          <ul className="list-disc pl-5">
            {group.titles.map((title, index) => (
              <li key={index}>{title}</li>
            ))}
          </ul>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        Action functions are bound during preparation. You can inspect the saved steps before granting permission to
        run.
      </p>
    </section>
  )
}
