import { authoringHref } from '@/lib/authoring-location'
import { readModulePaths } from '@/services/shared/module-paths'
import type { Prisma } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'
import { reviewedPlacements } from '@/lib/quality-journey/journey-suite-grouping'
import { hashResourceResolutionBundle, resourceResolutionBundleSchema } from '@/lib/quality-journey/discovery-contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'

type Scenario = {
  stableScenarioId: string
  scenarioRevisionId: string
  behavioralIntentJson: string
  enrichmentJson: string
  behavioralIntentHash: string
  decisions: { decision: string }[]
}
type Portfolio = { discoveryRevisionId: string; discoveryCompletionHash: string; scenarios: Scenario[] }
type Db = Prisma.TransactionClient
export function legacyIntentHash(rows: Scenario[]) {
  return hashCanonical(
    rows.map(({ scenarioRevisionId, behavioralIntentHash }) => ({ scenarioRevisionId, behavioralIntentHash })),
  )
}
async function placementPlan(
  db: Db,
  portfolio: Portfolio,
  targetProjectId: string,
  journeyId: string,
  distinguishLive = true,
) {
  if (!portfolio.discoveryRevisionId) return null
  const discovery = await db.qualityJourneyDiscoveryRevision.findFirst({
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
  const rows = [...portfolio.scenarios]
    .sort((a, b) => a.scenarioRevisionId.localeCompare(b.scenarioRevisionId))
    .filter(row => !row.decisions.some(decision => decision.decision === 'REJECTED'))
  const plan = reviewedPlacements(rows, resolution, distinguishLive)
  if (!plan) return null
  const frozen = JSON.parse(discovery.resourceScopeJson) as { resources: Array<{ id: string; contentHash: string }> }
  const modules = await db.module.findMany({
    where: { targetProjectId, archivedAt: null, id: { in: plan.map(group => group.moduleId) } },
    select: { id: true, name: true, updatedAt: true },
  })
  if (
    modules.some(
      row => !frozen.resources.some(r => r.id === 'module:' + row.id && r.contentHash === hashCanonical(row)),
    )
  )
    return null

  const paths = await readModulePaths(db, targetProjectId)
  if (plan.some(group => !paths.get(group.moduleId))) return null
  const groups = plan.map(group => ({ ...group, module: paths.get(group.moduleId)! }))
  return {
    groups,
    hash: hashCanonical({
      version: 'REVIEWED_PLACEMENT_V1',
      groups,
      intents: legacyIntentHash(rows),
      discovery: portfolio.discoveryCompletionHash,
    }),
  }
}
type ProposedGroup = { moduleId: string; name: string; titles: string[]; sharedTarget?: boolean }

export async function placementConflicts(db: Db, targetProjectId: string, proposed: ProposedGroup[]) {
  const key = (moduleId: string, name: string) =>
    JSON.stringify([moduleId, name.trim().normalize('NFKC').toLowerCase()])
  const suites = proposed.map(group => key(group.moduleId, group.name))
  const titles = proposed.flatMap(group =>
    (group.sharedTarget ? group.titles.slice(0, 1) : group.titles).map(title => key(group.moduleId, title)),
  )
  const suiteNames = new Set(suites),
    caseNames = new Set(titles)
  const duplicate = suiteNames.size !== suites.length || caseNames.size !== titles.length
  const existing = await db.testSuite.findMany({
    where: { targetProjectId, archivedAt: null, moduleId: { in: [...new Set(proposed.map(group => group.moduleId))] } },
    select: {
      id: true,
      name: true,
      moduleId: true,
      testCases: { where: { targetProjectId, archivedAt: null }, select: { id: true, title: true } },
    },
  })
  const links = existing.flatMap(suite => {
    const test = suite.testCases.find(row => caseNames.has(key(suite.moduleId, row.title)))
    if (!test && !suiteNames.has(key(suite.moduleId, suite.name))) return []
    return [
      {
        name: suite.name,
        href: authoringHref(targetProjectId, { module: suite.moduleId, suite: suite.id, preview: test?.id }),
      },
    ]
  })
  return duplicate || links.length ? { links } : null
}

export async function readReviewPlacement(
  db: Db,
  portfolio: Portfolio | undefined,
  targetProjectId: string,
  journeyId: string,
  stage: string,
  hostingMode?: string | null,
) {
  if (!portfolio || stage !== 'SCENARIO_REVIEW' || hostingMode !== 'APP_SERVER_LOCAL_V1') return undefined
  const plan = await placementPlan(db, portfolio, targetProjectId, journeyId)
  const approved = portfolio.scenarios.filter(s => s.decisions.some(d => d.decision === 'APPROVED'))
  const remaining = approved.length
    ? await placementPlan(db, { ...portfolio, scenarios: approved }, targetProjectId, journeyId)
    : null
  if (!plan) return null
  const titles = new Map(
    portfolio.scenarios.map(row => [
      row.scenarioRevisionId,
      (JSON.parse(row.behavioralIntentJson) as { title: string }).title,
    ]),
  )
  const present = (groups: typeof plan.groups) =>
    groups.map(group => ({
      ...group,
      suite: group.name,
      titles: group.caseTitles ?? group.scenarioRevisionIds.map(id => titles.get(id)!),
    }))
  const groups = present(plan.groups)
  return {
    hash: plan.hash,
    groups,
    conflict: await placementConflicts(db, targetProjectId, groups),
    remaining: remaining ? { hash: remaining.hash, groups: present(remaining.groups) } : undefined,
  }
}
export type ReviewPlacementData = NonNullable<Awaited<ReturnType<typeof readReviewPlacement>>>

/** A legacy approval authorizes only the original default-module singleton behavior. */
export async function hasReviewedPlacement(
  db: Db,
  portfolio: Portfolio & { approvedIntentHash: string | null },
  targetProjectId: string,
  journeyId: string,
) {
  const scenarios = portfolio.scenarios.filter(s => s.decisions.some(d => d.decision === 'APPROVED'))
  const ordered = [...scenarios].sort((a, b) =>
    Buffer.compare(Buffer.from(a.stableScenarioId), Buffer.from(b.stableScenarioId)),
  )
  if (legacyIntentHash(ordered) === portfolio.approvedIntentHash) return false
  const plan = await placementPlan(db, { ...portfolio, scenarios }, targetProjectId, journeyId)
  if (plan && plan.hash === portfolio.approvedIntentHash) return 'current' as const
  // Previously reviewed suites must retain their original approved names.
  const original = await placementPlan(db, { ...portfolio, scenarios }, targetProjectId, journeyId, false)
  if (!original || original.hash !== portfolio.approvedIntentHash)
    throw new ServiceError('The approved module or suite placement has changed.', 'CONFLICT')
  return true
}
