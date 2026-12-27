import type { Prisma } from '@prisma/client'
import {
  describeUnsupported,
  expectedTextIssue,
  type CriteriaCheck,
  type DesignProbe,
} from '@/lib/quality-journey/designer'
import {
  coverageCriteria,
  criterionPage,
  criterionText,
  type CoverageCharter,
} from '@/lib/quality-journey/requirement-coverage'
import { ServiceError } from '../shared/errors'
import { publicReadPath } from '../../../packages/cucumber-runtime/src/verified-navigation'
import { currentBrowserPreview } from './analysis-browser-grant'
import { ambiguousTargets, automaticChecks, searchDesign } from './journey-design-automatic'

type Preview = NonNullable<Awaited<ReturnType<typeof currentBrowserPreview>>>
type Scope = { journeyId: string; targetProjectId: string }
type Unit = CriteriaCheck['unsupported'][number] & {
  requirement?: CoverageCharter['requirements'][number]
  obligation?: NonNullable<CoverageCharter['obligations']>[number]
  signal?: string
}

/**
 * Uses the same planners as Scenario design and returns the pages they would check. The browser then refuses
 * any action on a protected page, such as a cart or an account, so only visible content counts there.
 */
function designPages(preview: Preview, routes: string[], charter: CoverageCharter): string[] | undefined {
  const allowed = (probes: DesignProbe[]) =>
    probes.every(probe => probe.kind === 'inspect' || publicReadPath(probe.route))
      ? [...new Set(probes.map(probe => probe.route))]
      : undefined
  const environments = [{ id: preview.environmentId, origin: preview.origin }]
  const requirements = charter.requirements.map(r => ({ id: r.requirementId, label: r.statement }))
  const automatic = automaticChecks(preview, routes, environments, requirements, charter)
  if (automatic) return allowed(automatic.probes)
  const search = searchDesign(preview, routes, environments, charter)
  if (search) {
    const page = new URL(search.request.page).pathname
    const others = allowed(search.interactions)
    return others && publicReadPath(page) ? [...new Set([page, ...others])] : undefined
  }
  const target = ambiguousTargets(preview, routes, environments, requirements, charter)
  return target && allowed(target.plans[0].plan.probes)
}

/** The separately reviewable parts of a charter. A signal outside every criterion still needs a check. */
function reviewUnits(charter: CoverageCharter): Unit[] {
  const assigned = new Set<string>()
  const units: Unit[] = charter.requirements.flatMap(requirement => {
    const obligations = charter.obligations?.filter(o => o.requirementId === requirement.requirementId) ?? []
    if (!obligations.length) {
      assigned.add(requirement.statement)
      return [{ key: 'requirement:' + requirement.requirementId, statement: requirement.statement, requirement }]
    }
    return obligations.map(obligation => {
      obligation.acceptanceSignals.forEach(signal => assigned.add(signal))
      return { key: 'obligation:' + obligation.obligationId, statement: obligation.statement, requirement, obligation }
    })
  })
  const extra = [...new Set(charter.acceptanceSignals)].filter(signal => !assigned.has(signal))
  return [...units, ...extra.map(signal => ({ statement: signal, signal }))]
}

function reducedCharter(charter: CoverageCharter, units: Unit[]): CoverageCharter {
  const requirements = charter.requirements.filter(r => units.some(unit => unit.requirement === r))
  const obligations = (charter.obligations ?? []).filter(o => units.some(unit => unit.obligation === o))
  const signals = new Set(units.flatMap(unit => unit.signal ?? unit.obligation?.acceptanceSignals ?? []))
  return {
    ...charter,
    requirements,
    obligations,
    acceptanceSignals: charter.acceptanceSignals?.filter(signal => signals.has(signal)),
  }
}

/** Names the expected text that alone makes a criterion impossible to check. */
function textIssue(charter: CoverageCharter, unit: Unit) {
  for (const criterion of coverageCriteria(reducedCharter(charter, [unit]))) {
    const text = criterionText(criterion)
    const issue = text && expectedTextIssue(text)
    if (issue) return { reason: `Appraise can’t look for “${text}”. ${issue}` }
  }
}

/**
 * Criteria that name a page are checked there, and the others share one page. Finds the shared page that supports
 * the most criteria, then lists the ones that cannot be checked.
 */
export function checkCriteria(preview: Preview, charter: CoverageCharter): CriteriaCheck {
  const units = reviewUnits(charter)
  const named = coverageCriteria(charter).flatMap(criterion => criterionPage(criterion) ?? [])
  let best: Unit[] = []
  for (const { path, observed } of preview.pages) {
    if (!observed) continue
    const routes = [...new Set([path, ...named])]
    const pages = designPages(preview, routes, charter)
    if (pages) return { pages: pages.map(route => preview.origin + route), unsupported: [] }
    const supported: Unit[] = []
    for (const unit of units)
      if (designPages(preview, routes, reducedCharter(charter, [...supported, unit]))) supported.push(unit)
    if (supported.length > best.length) best = supported
  }
  return {
    unsupported: units
      .filter(unit => !best.includes(unit))
      .map(unit => ({ key: unit.key, statement: unit.statement, ...textIssue(charter, unit) })),
  }
}

/**
 * Reads the criteria under review and the page observations Scenario design will use. Without a page preview
 * there is nothing to compare, and a design that already started keeps its own findings.
 */
async function readCriteriaUnderReview(tx: Prisma.TransactionClient, { journeyId, targetProjectId }: Scope) {
  const design = await tx.journeyDesign.findFirst({
    where: { journeyId, targetProjectId, status: 'WAITING', planJson: null },
    select: { journey: { select: { stage: true, hostingMode: true, activeRevisionIdsJson: true } } },
  })
  if (design?.journey.stage !== 'ANALYSIS_REVIEW' || design.journey.hostingMode !== 'APP_SERVER_LOCAL_V1') return
  const preview = await currentBrowserPreview(tx, { journeyId, targetProjectId })
  if (!preview?.recheck) return
  const revision = await tx.qualityJourneyAnalysisRevision.findFirst({
    where: {
      journeyId,
      targetProjectId,
      artifactRevisionId: JSON.parse(design.journey.activeRevisionIdsJson).analysis ?? '',
    },
    select: { artifact: { select: { artifactJson: true } } },
  })
  if (!revision) return
  const charter: CoverageCharter = JSON.parse(revision.artifact.artifactJson)
  return { preview, charter, check: checkCriteria(preview, charter) }
}

export async function readCriteriaCheck(tx: Prisma.TransactionClient, scope: Scope) {
  return (await readCriteriaUnderReview(tx, scope))?.check
}

/** Refuses an approval that Scenario design could not act on. Otherwise returns the pages it would check. */
export async function assertCriteriaCanBeChecked(tx: Prisma.TransactionClient, scope: Scope, requestedPage?: string) {
  const review = await readCriteriaUnderReview(tx, scope)
  if (!review) return
  const { preview, charter, check } = review
  const pages = check.pages ?? []
  if (check.unsupported.length)
    throw new ServiceError(
      `Appraise can’t check every criterion in this Journey: ${check.unsupported.map(describeUnsupported).join(' ')} Request a change to these before approving.`,
      'CONFLICT',
    )
  if (!requestedPage) return pages
  if (pages.length > 1) {
    if (pages.includes(requestedPage)) return pages
    throw new ServiceError('The pages for these criteria changed. Reload before approving.', 'CONFLICT')
  }
  const requested = new URL(requestedPage)
  if (requested.origin !== preview.origin || !designPages(preview, [requested.pathname], charter))
    throw new ServiceError(
      `Appraise can’t check these criteria on that page. Choose ${pages[0]} as the page to check.`,
      'CONFLICT',
    )
  return [requestedPage]
}
