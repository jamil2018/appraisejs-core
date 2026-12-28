import type { Prisma } from '@prisma/client'
import { ZodError } from 'zod'
import { analysisCharterSchema, hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { criterionPage } from '@/lib/quality-journey/requirement-coverage'
import { currentBrowserPreview, sensitivePage } from '@/services/coordinator/analysis-browser-grant'
import { designContext, readVerifiedDesign } from '@/services/coordinator/journey-design-knowledge'
import { readAnalysisDiscoveryTarget } from '@/services/coordinator/quality-journey-managed-discovery-setup'
import { ServiceError } from '@/services/shared/errors'
import { publicText, routeSchema } from './contracts'
import type { Source } from './types'

type Db = Prisma.TransactionClient
type Preview = NonNullable<Awaited<ReturnType<typeof currentBrowserPreview>>>
const result = 'ANALYSIS_BROWSER_RESULT'
const journeyLimit = 12
const requirementLimit = 32
const include = {
  // Use the same recovery precedence as readBrowserGrant. The canonical reader verifies both payloads.
  artifacts: {
    where: { kind: result, identityKey: { in: [result, result + ':recovered'] } },
    orderBy: { identityKey: 'desc' },
    take: 1,
    select: { id: true, contentHash: true, createdAt: true },
  },
  designer: { select: { status: true } },
  activeDiscoveryRevision: {
    include: {
      analysisRevision: { include: { artifact: true, publication: true } },
      analysisDecision: { include: { artifact: true } },
    },
  },
} satisfies Prisma.QualityJourneyInclude
type Journey = Prisma.QualityJourneyGetPayload<{ include: typeof include }>
type Discovery = NonNullable<Journey['activeDiscoveryRevision']>

function currentDiscovery(journey: Journey, discovery: Discovery) {
  const { analysisRevision: revision, analysisDecision: decision, cycleId } = discovery
  const { publication, artifact } = revision
  return (
    !discovery.invalidatedAt &&
    !discovery.supersededAt &&
    [revision, publication, artifact, decision, decision.artifact].every(row => row?.journeyId === journey.id) &&
    [revision, artifact, decision.artifact].every(
      row => row.targetProjectId === journey.targetProjectId && row.cycleId === cycleId,
    ) &&
    artifact.id === discovery.analysisArtifactId &&
    artifact.artifactId === discovery.analysisRevisionArtifactId &&
    artifact.kind === 'ANALYSIS_CHARTER_REVISION'
  )
}

function approvedDecision(discovery: Discovery) {
  const { analysisRevision: revision, analysisDecision: decision } = discovery
  return (
    decision.analysisRevisionId === revision.id &&
    decision.actor === 'USER' &&
    decision.decision === 'APPROVED' &&
    decision.artifact.kind === 'JOURNEY_APPROVAL' &&
    decision.artifact.artifactId === discovery.analysisApprovalArtifactId &&
    decision.artifact.contentHash === discovery.analysisApprovalContentHash &&
    revision.publication?.reviewHash === decision.reviewHash
  )
}

function approvalMatches(journey: Journey, discovery: Discovery) {
  const { analysisRevision: revision, analysisDecision: decision } = discovery
  const approval = JSON.parse(decision.artifact.artifactJson)
  if (!approval?.approvalId) return false
  const expected = {
    approvalId: decision.artifact.artifactId,
    contentHash: revision.contentHash,
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    analysisRevisionId: revision.id,
    commandId: decision.commandId,
    reviewHash: decision.reviewHash,
    decision: decision.decision,
    actor: decision.actor,
  }
  return (
    hash(approval) === decision.artifact.contentHash &&
    Object.entries(expected).every(([field, value]) => approval[field] === value)
  )
}

function activeRevisions(journey: Journey, discovery: Discovery) {
  const active = JSON.parse(journey.activeRevisionIdsJson)
  if (active?.analysis && active.journey && discovery.analysisRevision.artifactRevisionId === active.analysis)
    return active
}

function reviewedCharter(journey: Journey, discovery: Discovery) {
  const { analysisRevision: revision, analysisDecision: decision, cycleId } = discovery
  const { publication, artifact } = revision
  const active = activeRevisions(journey, discovery)
  if (!active) return
  if (!currentDiscovery(journey, discovery) || !approvedDecision(discovery) || !approvalMatches(journey, discovery))
    return
  const charter = analysisCharterSchema.parse(JSON.parse(artifact.artifactJson))
  if (
    [
      hash(charter),
      artifact.contentHash,
      publication?.artifactHash,
      decision.contentHash,
      discovery.analysisRevisionContentHash,
    ].some(digest => digest !== revision.contentHash)
  )
    return
  const matches = [
    charter.journeyId === journey.id,
    charter.targetProjectId === journey.targetProjectId,
    charter.analysisRevisionId === active.analysis,
    charter.requirementRevisionId === active.journey,
    charter.cycleId === cycleId,
    charter.charterId === revision.artifactId,
  ]
  if (matches.every(Boolean)) return charter
}

async function activeGroups(db: Db, targetProjectId: string, discovery: Discovery, ids: string[]) {
  const groups = await db.locatorGroup.findMany({
    where: { targetProjectId, id: { in: ids }, archivedAt: null, module: { targetProjectId, archivedAt: null } },
    select: { id: true, route: true, moduleId: true, module: { select: { name: true } } },
  })
  const frozen = groups
    .map(({ id, route, moduleId }) => ({ id, route, moduleId }))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (
    groups.length !== ids.length ||
    hash(frozen) !== discovery.locatorRegistryHash ||
    groups.some(group => group.moduleId !== groups[0].moduleId)
  )
    return
  return { groups, frozen }
}

function reviewMode(mode: string) {
  return mode === 'DIRECT' || mode === 'DELEGATED' ? mode : 'UNKNOWN'
}

async function requirements(
  db: Db,
  journey: Journey,
  discovery: Discovery,
  environmentId: string,
  onLimit?: () => void,
) {
  const charter = reviewedCharter(journey, discovery)
  const { analysisDecision: decision } = discovery
  if (!charter) return
  const target = readAnalysisDiscoveryTarget(decision.artifact.artifactJson)
  if (target?.environmentId !== environmentId) return
  const { scopeHash } = await designContext(journey, discovery, environmentId, db)
  const targetProjectId = journey.targetProjectId
  const registry = await activeGroups(db, targetProjectId, discovery, [
    target.locatorGroupId,
    ...(target.otherLocatorGroupIds ?? []),
  ])
  if (!registry) return
  const { groups, frozen } = registry
  const subject = groups[0].module.name
  const mode = reviewMode(decision.approvalMode)
  const revision = hash({ scopeHash, approval: decision.artifact.contentHash, mode, subject, groups: frozen })
  const href =
    '/knowledge/requirements/' +
    encodeURIComponent(discovery.analysisRevisionId) +
    '?project=' +
    encodeURIComponent(targetProjectId)
  if (charter.requirements.length > requirementLimit) onLimit?.()
  // Reusing a cited check is not independent corroboration of its source.
  return charter.requirements
    .slice(0, requirementLimit)
    .filter(req => !req.sourceRefs.some(ref => ref.startsWith('memory.')))
    .map((req): Source => {
      // A multi-page charter may have a shared high-level requirement. Never assign it the first page by default.
      const pages = charter.obligations
        .filter(o => o.requirementId === req.requirementId)
        .map(o => criterionPage({ behavior: o.statement }))
      const named = criterionPage({ behavior: req.statement })
      const page = named ?? pages[0] ?? (groups.length === 1 ? groups[0].route : '')
      const consistent = pages.every(path => path === page || (!path && (named || groups.length === 1)))
      const route = groups.some(group => group.route === page) && consistent ? page : ''
      return {
        kind: 'REQUIREMENT',
        sourceId: 'requirement:' + journey.id + ':' + req.requirementId,
        revision,
        subject,
        property: 'Requirement ' + req.requirementId,
        value: req.statement,
        environmentId,
        route,
        mode,
        journeyId: journey.id,
        href,
        group: decision.artifact.id,
        recordedAt: decision.createdAt,
      }
    })
}

function publicPage(preview: Preview, page: Preview['pages'][number]) {
  return (
    page.observed &&
    !page.partial &&
    !page.access &&
    !preview.sensitiveStart &&
    !sensitivePage(preview.origin, page.path)
  )
}

function observations(journey: Journey, preview: Preview, href: string) {
  const [capture] = journey.artifacts
  const rows: Source[] = []
  const seen = new Set<string>()
  for (const [i, page] of preview.pages.entries()) {
    if (!publicPage(preview, page)) continue
    for (const [j, control] of page.controls.entries()) {
      if (!control.name || !['button', 'link', 'heading', 'status', 'searchbox', 'textbox'].includes(control.role))
        continue
      const key = hash({ route: page.path, control })
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({
        kind: 'OBSERVATION',
        sourceId: capture.id + ':' + i + ':' + j,
        revision: capture.contentHash,
        observedKey: hash({ name: control.name, role: control.role, region: control.region }),
        subject: control.name,
        property: control.region + ' ' + control.role,
        value: control.enabled ? 'Visible and enabled' : 'Visible and disabled',
        environmentId: preview.environmentId,
        route: page.path,
        mode: 'UNKNOWN',
        journeyId: journey.id,
        href,
        group: capture.id,
        recordedAt: capture.createdAt,
      })
    }
  }
  return rows
}

async function signals(db: Db, journey: Journey, preview: Preview, href: string): Promise<Source[]> {
  if (!journey.activeDiscoveryRevisionId || journey.designer?.status !== 'READY') return []
  const scope = {
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    discoveryRevisionId: journey.activeDiscoveryRevisionId,
  }
  const design = await readVerifiedDesign(scope, db)
  if (design?.environmentId !== preview.environmentId) return []
  const checks = await db.journeyVerification.findMany({
    where: { ...scope, id: { in: design.checks.map(c => c.id) }, status: 'VERIFIED' },
    select: { id: true, checkedAt: true },
  })
  return design.checks.flatMap((check): Source[] => {
    const verified = checks.find(c => c.id === check.id)
    const route = check.probe.route
    // Never project a held action, a query, a selector, or a result reached on another page.
    if (
      !verified ||
      check.probe.kind === 'inspect' ||
      check.probe.detailRoute ||
      check.bindings.destination ||
      !preview.pages.some(page => page.path === route && publicPage(preview, page))
    )
      return []
    return [
      {
        kind: 'OBSERVATION',
        sourceId: check.id,
        revision: check.evidenceHash,
        subject: check.subject,
        property: check.probe.kind,
        value: check.signal,
        environmentId: preview.environmentId,
        route,
        mode: 'UNKNOWN',
        journeyId: journey.id,
        href,
        group: check.observationId,
        recordedAt: verified.checkedAt,
      },
    ]
  })
}

async function eligible<T>(read: () => Promise<T>) {
  try {
    return await read()
  } catch (error) {
    // Ineligible or damaged artifacts do not invalidate unrelated evidence. Database failures must propagate.
    if (!(error instanceof ServiceError || error instanceof SyntaxError || error instanceof ZodError)) throw error
  }
}

/** Resolve only live, scoped source fields. No transcript, DOM, credential, or approval command leaves this reader. */
export async function journeySources(
  db: Db,
  { projectId: targetProjectId, accountKey }: { projectId: string; accountKey?: string },
  onLimit?: () => void,
  journeyId?: string,
): Promise<Source[]> {
  if (!accountKey) return []
  const journeys = await db.qualityJourney.findMany({
    where: {
      targetProjectId,
      ...(journeyId ? { id: journeyId } : {}),
      managedWorkerProvider: 'CHATGPT',
      managedChatGptAccountKey: accountKey,
      hostingMode: 'APP_SERVER_LOCAL_V1',
      artifacts: { some: { kind: result, targetProjectId } },
    },
    include,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: journeyLimit + 1,
  })
  const rows: Source[] = []
  if (journeys.length > journeyLimit) onLimit?.()
  for (const journey of journeys.slice(0, journeyLimit)) {
    const preview = await eligible(() => currentBrowserPreview(db, { journeyId: journey.id, targetProjectId }))
    if (!preview || !journey.artifacts.length) continue
    const href =
      '/quality-journeys/' + encodeURIComponent(journey.id) + '?project=' + encodeURIComponent(targetProjectId)
    const discovery = journey.activeDiscoveryRevision
    if (discovery) {
      const reviewed = await eligible(() => requirements(db, journey, discovery, preview.environmentId, onLimit))
      if (!reviewed) continue
      rows.push(...reviewed)
      rows.push(...((await eligible(() => signals(db, journey, preview, href))) ?? []))
    } else if (!['ANALYSIS', 'ANALYSIS_REVIEW'].includes(journey.stage)) continue
    rows.push(...observations(journey, preview, href))
  }
  return rows.filter(
    row => routeSchema.safeParse(row.route).success && [row.subject, row.property, row.value].every(publicText),
  )
}
