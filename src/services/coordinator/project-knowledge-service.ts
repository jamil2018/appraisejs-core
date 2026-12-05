import { Prisma, type PrismaClient } from '@prisma/client'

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

export async function listProjectKnowledgeRequirements(
  { targetProjectId, page = 1, q }: { targetProjectId: string; page?: number; q?: string },
  client: PrismaClient = prisma,
) {
  if (!Number.isSafeInteger(page) || page < 1) throw new ServiceError('Page is invalid.', 'VALIDATION', 400)
  const scope = { targetProjectId, artifact: { targetProjectId } }
  const search = entityQuery(q)
  const offset = (page - 1) * pageSize
  const matching = Prisma.sql`
    FROM QualityJourneyAnalysisRevision AS revision
    JOIN QualityJourneyArtifact AS artifact ON artifact.id = revision.artifactRecordId
    LEFT JOIN QualityJourneyRevision AS brief ON brief.id = (
      SELECT first.id FROM QualityJourneyRevision AS first
      WHERE first.journeyId = revision.journeyId ORDER BY first.revision ASC LIMIT 1
    )
    WHERE revision.targetProjectId = ${targetProjectId} AND artifact.targetProjectId = ${targetProjectId}
      AND (
        instr(lower(CASE WHEN json_valid(brief.contentJson)
          THEN json_extract(brief.contentJson, '$.objective') END), lower(${search})) > 0
        OR instr(lower(CASE WHEN json_valid(artifact.artifactJson)
          THEN json_extract(artifact.artifactJson, '$.objectives[0]') END), lower(${search})) > 0
      )
  `
  const matches = search
    ? await client.$transaction([
        client.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`SELECT count(*) AS total ${matching}`),
        client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT revision.id ${matching}
          ORDER BY revision.createdAt DESC, revision.id DESC LIMIT ${pageSize} OFFSET ${offset}
        `),
      ])
    : undefined
  const where = matches ? { ...scope, id: { in: matches[1].map(row => row.id) } } : scope
  const [total, rows] = await Promise.all([
    matches ? Number(matches[0][0]?.total ?? 0) : client.qualityJourneyAnalysisRevision.count({ where }),
    client.qualityJourneyAnalysisRevision.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: matches ? 0 : offset,
      take: pageSize,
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
            revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true } },
          },
        },
      },
    }),
  ])

  return {
    page,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    total,
    entries: rows.map(row => {
      const charter = parseCharter(row.artifact.artifactJson, row)
      return {
        id: row.id,
        journeyId: row.journeyId,
        journeyTitle: qualityJourneyRequirementSummary(row.journey.revisions[0]?.contentJson ?? ''),
        revision: row.revision,
        requirementCount: charter?.requirements.length ?? null,
        objective: charter?.objectives[0] ?? 'Saved structure unavailable',
        available: Boolean(charter),
        status: revisionStatus(row.decision?.decision, Boolean(row.publication)),
        createdAt: row.createdAt,
      }
    }),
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
    charter: parseCharter(row.artifact.artifactJson, row),
  }
}
