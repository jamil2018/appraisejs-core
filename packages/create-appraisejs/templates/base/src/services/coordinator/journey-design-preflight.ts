import type { Prisma } from '@prisma/client'
import type { CriteriaCheck } from '@/lib/quality-journey/designer'
import type { CoverageCharter } from '@/lib/quality-journey/requirement-coverage'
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
 * Uses the same planners as Scenario design. The browser then refuses any action on a protected page,
 * such as a cart or an account, so only visible content counts there.
 */
function hasDesign(preview: Preview, routes: string[], charter: CoverageCharter) {
  const environments = [{ id: preview.environmentId, origin: preview.origin }]
  const requirements = charter.requirements.map(r => ({ id: r.requirementId, label: r.statement }))
  const automatic = automaticChecks(preview, routes, environments, requirements, charter)
  if (automatic) return automatic.probes.every(probe => probe.kind === 'inspect' || publicReadPath(probe.route))
  const search = searchDesign(preview, routes, environments, charter)
  if (search) return publicReadPath(new URL(search.request.page).pathname)
  const target = ambiguousTargets(preview, routes, environments, requirements, charter)
  return !!target && publicReadPath(target.route)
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

/** Finds the page that supports the most criteria, then lists the ones it cannot check. */
export function checkCriteria(preview: Preview, charter: CoverageCharter): CriteriaCheck {
  const units = reviewUnits(charter)
  let best: Unit[] = []
  for (const { path, observed } of preview.pages) {
    if (!observed) continue
    if (hasDesign(preview, [path], charter)) return { page: preview.origin + path, unsupported: [] }
    const supported: Unit[] = []
    for (const unit of units)
      if (hasDesign(preview, [path], reducedCharter(charter, [...supported, unit]))) supported.push(unit)
    if (supported.length > best.length) best = supported
  }
  return {
    unsupported: units.filter(unit => !best.includes(unit)).map(({ key, statement }) => ({ key, statement })),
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

/** Refuses an approval that Scenario design could not act on, while the criteria can still be changed. */
export async function assertCriteriaCanBeChecked(tx: Prisma.TransactionClient, scope: Scope, requestedPage?: string) {
  const review = await readCriteriaUnderReview(tx, scope)
  if (!review) return
  const { preview, charter, check } = review
  if (check.unsupported.length)
    throw new ServiceError(
      `Appraise can’t check every criterion in this Journey: ${check.unsupported.map(item => item.statement).join(' ')} Request a change to these before approving.`,
      'CONFLICT',
    )
  if (!requestedPage) return
  const requested = new URL(requestedPage)
  if (requested.origin !== preview.origin || !hasDesign(preview, [requested.pathname], charter))
    throw new ServiceError(
      `Appraise can’t check these criteria on that page. Choose ${check.page} as the page to check.`,
      'CONFLICT',
    )
}
