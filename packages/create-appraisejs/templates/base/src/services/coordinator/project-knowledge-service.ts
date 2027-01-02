import {
  reconcileBehaviors,
  applyKnowledge,
  persistKnowledge,
  claimId,
  understandingId,
  shareableKnowledge,
} from './project-understandings'
import { knowledgeRunSelect, evidenceRuns, type RunSource } from './knowledge-run-evidence'
import { newestEvidence } from '@/lib/quality-journey/understanding-evidence'
import { type FeatureMap, targetObservationBundleSchema } from '@/lib/quality-journey/discovery-contracts'
import { capturedControlFacts } from './quality-journey-discovery-control-presence'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { analysisCharterSchema } from '@/lib/quality-journey/analysis-contracts'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { entityQuery } from '@/lib/entity-search'
import { ServiceError } from '@/services/shared/errors'

const pageSize = 40

function revisionStatus(decision: string | undefined, published: boolean) {
  if (!decision) return published ? 'In review' : 'Draft'
  return decision.charAt(0).toUpperCase() + decision.slice(1).toLowerCase()
}

function parseCharter(
  value: string,
  expected: { journeyId: string; targetProjectId: string; artifactRevisionId: string },
) {
  let payload: unknown
  try {
    payload = JSON.parse(value)
  } catch {
    return null
  }
  const parsed = analysisCharterSchema.safeParse(payload)
  if (
    !parsed.success ||
    parsed.data.journeyId !== expected.journeyId ||
    parsed.data.targetProjectId !== expected.targetProjectId ||
    parsed.data.analysisRevisionId !== expected.artifactRevisionId
  )
    return null
  return parsed.data
}

function json(value: string) {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

const discoverySelect = {
  id: true,
  targetProjectId: true,
  journeyId: true,
  analysisRevisionId: true,
  status: true,
  invalidatedAt: true,
  supersededAt: true,
  targetObservationJson: true,
} as const

function discoveryBundle(row: {
  id: string
  targetProjectId: string
  journeyId: string
  artifactRevisionId: string
  journey: {
    activeDiscoveryRevision: {
      id: string
      targetProjectId: string
      journeyId: string
      analysisRevisionId: string
      status: string
      invalidatedAt: Date | null
      supersededAt: Date | null
      targetObservationJson: string | null
    } | null
  }
}) {
  const d = row.journey.activeDiscoveryRevision
  if (
    !d?.targetObservationJson ||
    d.status !== 'COMPLETED' ||
    d.invalidatedAt ||
    d.supersededAt ||
    d.analysisRevisionId !== row.id ||
    d.targetProjectId !== row.targetProjectId ||
    d.journeyId !== row.journeyId
  )
    return null
  const bundle = targetObservationBundleSchema.safeParse(json(d.targetObservationJson)).data
  if (
    !bundle ||
    bundle.analysisRevision.revisionId !== row.artifactRevisionId ||
    bundle.targetProjectId !== row.targetProjectId ||
    bundle.journeyId !== row.journeyId
  )
    return null
  return bundle
}
function observations(bundle: ReturnType<typeof discoveryBundle>) {
  if (!bundle) return []
  return bundle.observations.flatMap(({ fact, routeId, confidence, observationId }) => {
    if (confidence !== 'HIGH' || !capturedControlFacts([fact]).length || !/^\/[a-zA-Z0-9/_-]*$/.test(routeId)) return []
    const statement = fact.replace(
      /^Appraise observed a visible (.+) in the captured target document\.$/,
      'The page has a visible $1.',
    )
    return [{ statement, route: routeId, observationId, observedAt: bundle.observedAt }]
  })
}

export type KnowledgeItem = {
  label?: string
  needsReview?: boolean
  runs: RunSource[]
  kind: 'behavior' | 'fact'
  statement: string
  route?: string
  sources: {
    id: string
    discoveryId?: string
    revision: number
    features?: { path: string[]; relationships: { kind: string; path: string[] }[] }[]
    originalStatement?: string
    equivalentTo?: string
    anchor: string
    journeyId: string
    investigation?: {
      reportId: string
      scenarioId: string
      attemptId: string
      citations: number[]
      confidence: 'HIGH' | 'MEDIUM'
    }
  }[]
}

function sameCoverage(run: RunSource, latest: RunSource) {
  const reportId = latest.coverageReportId ?? latest.investigation?.reportId
  return (
    run.investigation?.reportId === reportId &&
    (run.coverageCompletedAt ?? run.completedAt).getTime() ===
      (latest.coverageCompletedAt ?? latest.completedAt).getTime()
  )
}

function* latestInvestigations(item: KnowledgeItem) {
  const runs = newestEvidence(item.runs)
  const latest = runs[0]
  if (!latest) return
  const seen = new Set<string>()
  for (const run of runs) {
    const investigation = run.investigation
    if (!investigation?.attemptId || !investigation.scenarioId || seen.has(investigation.attemptId)) continue
    if (!sameCoverage(run, latest)) continue
    seen.add(investigation.attemptId)
    yield { ...investigation, attemptId: investigation.attemptId, scenarioId: investigation.scenarioId }
  }
}

/** Each observation remains a separate fact, attached to its own cited investigation. */
export function investigationFacts(items: KnowledgeItem[]) {
  const facts: KnowledgeItem[] = []
  for (const item of items) {
    if (item.kind !== 'behavior' || item.needsReview) continue
    for (const investigation of latestInvestigations(item)) {
      const source = item.sources.find(candidate => candidate.journeyId === investigation.journeyId)
      const feature = source?.features?.[0]
      if (!source || !feature?.path.length) continue
      for (const [index, behavior] of (investigation.behaviors ?? []).entries()) {
        const statement = behavior.statement.trim().replace(/\s+/gu, ' ')
        const label = behavior.label.trim()
        if (
          !statement ||
          !label ||
          !behavior.citations.length ||
          !shareableKnowledge(JSON.stringify([statement, label, behavior.subfeature]))
        )
          continue
        const path = behavior.subfeature.trim() ? [...feature.path, behavior.subfeature.trim()] : [...feature.path]
        const route = behavior.route && /^\/(?!\/)[\w.~/-]*$/.test(behavior.route) ? behavior.route : undefined
        facts.push({
          kind: 'fact',
          statement,
          label,
          route,
          runs: [],
          sources: [
            {
              id: source.id,
              revision: source.revision,
              journeyId: investigation.journeyId,
              anchor: `investigation-${investigation.attemptId}-${index}`,
              features: [{ path, relationships: feature.relationships }],
              investigation: {
                reportId: investigation.reportId,
                scenarioId: investigation.scenarioId,
                attemptId: investigation.attemptId,
                citations: behavior.citations,
                confidence: behavior.confidence,
              },
            },
          ],
        })
      }
    }
  }
  return facts
}

export async function knowledgeEvidence(
  targetProjectId: string,
  client: Prisma.TransactionClient,
  journeyId?: string,
  includeRuns = true,
  excludeInvestigationReportId?: string,
) {
  const flagged = new Set<string>()
  const query = {
    where: {
      targetProjectId,
      ...(journeyId && { journeyId }),
      artifact: { targetProjectId },
      journey: { targetProjectId },
      decision: { decision: 'APPROVED' },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      revision: true,
      journeyId: true,
      targetProjectId: true,
      artifactRevisionId: true,
      artifact: { select: { artifactJson: true } },
      journey: {
        select: {
          activeCycleId: true,
          activeRevisionIdsJson: true,
          activeDiscoveryRevision: { select: discoverySelect },
        },
      },
    },
  } satisfies Prisma.QualityJourneyAnalysisRevisionFindManyArgs
  // Classification-only reads can skip execution history.
  const rows = includeRuns
    ? await client.qualityJourneyAnalysisRevision.findMany({
        ...query,
        select: { ...query.select, journey: { select: { ...query.select.journey.select, ...knowledgeRunSelect } } },
      })
    : (await client.qualityJourneyAnalysisRevision.findMany(query)).map(row => ({
        ...row,
        journey: {
          ...row.journey,
          activeTriageReportId: null,
          triageReports: [],
          designer: null,
          activeScenarioPortfolioRevision: null,
        },
      }))

  const items: KnowledgeItem[] = []
  for (const row of rows) {
    if (json(row.journey.activeRevisionIdsJson)?.analysis !== row.artifactRevisionId) continue
    const charter = parseCharter(row.artifact.artifactJson, row)
    if (!charter) continue
    const bundle = discoveryBundle(row)
    const discoveryId = bundle && row.journey.activeDiscoveryRevision?.id
    for (const id of bundle?.reviewKnowledgeIds ?? []) flagged.add(id)
    const features: FeatureMap = bundle?.featureMap ?? []
    const byRequirement = includeRuns ? evidenceRuns(row, excludeInvestigationReportId) : undefined
    function add(kind: KnowledgeItem['kind'], value: string, anchor: string, route?: string, runs: RunSource[] = []) {
      const assigned: Pick<FeatureMap[number], 'path' | 'relationships'>[] = features.filter(feature =>
        kind === 'behavior'
          ? feature.requirementIds.some(id => anchor === 'requirement-' + id)
          : feature.observationIds.some(id => anchor === 'observation-' + id),
      )
      const statement = value.trim().replace(/\s+/gu, ' ')
      if (!statement) return
      const item: KnowledgeItem = { kind, statement, route, runs, sources: [] }
      item.sources.push({
        id: row.id,
        revision: row.revision,
        anchor,
        ...(discoveryId && { discoveryId }),
        ...(kind === 'behavior' &&
          bundle?.equivalentBehaviors?.length && {
            equivalentTo: bundle.equivalentBehaviors.find(link => anchor === 'requirement-' + link.requirementId)
              ?.knowledgeId,
          }),
        ...(assigned.length && {
          features: assigned.map(({ path, relationships }) => ({
            path,
            relationships: relationships.map(({ kind, target }) => ({ kind, path: features[target].path })),
          })),
        }),
        journeyId: row.journeyId,
      })
      items.push(item)
    }
    for (const requirement of charter.requirements)
      add(
        'behavior',
        requirement.statement,
        'requirement-' + requirement.requirementId,
        undefined,
        byRequirement?.get(requirement.requirementId),
      )
    for (const fact of observations(bundle))
      add('fact', fact.statement, 'observation-' + fact.observationId, fact.route)
  }
  // Keep evidence attached to its own requirement until reviewed source
  // classifications have been applied. Identical wording is not a join key.
  if (!journeyId && items.length) await applyKnowledge(client, targetProjectId, items)
  for (const item of items)
    if (flagged.has(understandingId(targetProjectId, item)) || flagged.has(claimId(targetProjectId, item)))
      item.needsReview = true
  return [...items, ...investigationFacts(items)]
}

export async function recordJourneyKnowledge(tx: Prisma.TransactionClient, projectId: string, journeyId: string) {
  const items = await knowledgeEvidence(projectId, tx, journeyId)
  await persistKnowledge(tx, projectId, items)
}

export async function activeKnowledge(
  projectId: string,
  client: Prisma.TransactionClient,
  options: { includeRuns?: boolean; excludeInvestigationReportId?: string } = {},
) {
  const items = await knowledgeEvidence(
    projectId,
    client,
    undefined,
    options.includeRuns,
    options.excludeInvestigationReportId,
  )
  return reconcileBehaviors(projectId, items)
}

export async function listProjectKnowledge(
  { targetProjectId, page = 1, q }: { targetProjectId: string; page?: number; q?: string },
  client: PrismaClient = prisma,
) {
  if (!Number.isSafeInteger(page) || page < 1) throw new ServiceError('Page is invalid.', 'VALIDATION', 400)
  const search = entityQuery(q).toLowerCase()
  const entries = (await activeKnowledge(targetProjectId, client))
    .filter(item =>
      [
        item.route,
        item.statement,
        item.label,
        ...item.sources.map(s => s.originalStatement),
        ...item.sources.flatMap(s => s.features?.flatMap(f => f.path) ?? []),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search),
    )
    .sort((a, b) => a.kind.localeCompare(b.kind))
  const total = entries.length
  return {
    page,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    total,
    entries: entries.slice((page - 1) * pageSize, page * pageSize),
  }
}

export async function getProjectKnowledgeRequirements(
  { targetProjectId, revisionId }: { targetProjectId: string; revisionId: string },
  client: PrismaClient = prisma,
) {
  const row = await client.qualityJourneyAnalysisRevision.findFirst({
    where: { id: revisionId, targetProjectId, artifact: { targetProjectId } },
    select: {
      id: true,
      artifactRevisionId: true,
      journeyId: true,
      targetProjectId: true,
      revision: true,
      createdAt: true,
      artifact: { select: { artifactJson: true } },
      publication: { select: { publishedAt: true } },
      decision: { select: { decision: true } },
      journey: {
        select: {
          activeDiscoveryRevision: { select: discoverySelect },
          revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true } },
        },
      },
    },
  })
  if (!row) throw new ServiceError('Requirements revision not found.', 'NOT_FOUND', 404)
  return {
    id: row.id,
    journeyId: row.journeyId,
    journeyTitle: qualityJourneyRequirementSummary(row.journey.revisions[0]?.contentJson ?? ''),
    revision: row.revision,
    status: revisionStatus(row.decision?.decision, Boolean(row.publication)),
    createdAt: row.createdAt,
    observations: observations(discoveryBundle(row)),
    charter: parseCharter(row.artifact.artifactJson, row),
  }
}
