import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey'
import { withProjectScope } from '@/lib/project-scope'
import { compareProjectReports } from '@/services/report/report-comparison-service'
import { ServiceError } from '@/services/shared/errors'

export function parseConversationReportRequest(content: string) {
  const normalized = content
    .trim()
    .replace(/[.!?]$/, '')
    .toLowerCase()
  if (normalized === 'show recent reports' || normalized === 'show reports') return { kind: 'RECENT' as const }
  if (normalized === 'compare latest reports') return { kind: 'COMPARE_LATEST' as const }
  if (/^compare reports?\b/i.test(content.trim())) {
    const match = /^compare reports?\s+(\S+)\s+(?:and|with|to|vs\.?)\s+(\S+)$/i.exec(
      content.trim().replace(/[!?]$/, ''),
    )
    if (
      match &&
      match[1] !== match[2] &&
      match.slice(1).every(id => qualityJourneyIdentifierSchema.safeParse(id).success)
    )
      return { kind: 'COMPARE_SELECTED' as const, baselineReportId: match[1], candidateReportId: match[2] }
    return { kind: 'CLARIFY' as const }
  }
  return null
}

/** Project-scoped, bounded facts from persisted report/run records; no provider-authored verdict. */
export async function answerConversationReportRequest(
  targetProjectId: string,
  request: NonNullable<ReturnType<typeof parseConversationReportRequest>>,
  client: PrismaClient = prisma,
) {
  qualityJourneyIdentifierSchema.parse(targetProjectId)
  if (request.kind === 'CLARIFY') return { kind: request.kind, items: [] }
  if (request.kind === 'COMPARE_SELECTED') {
    try {
      const comparison = await compareProjectReports(
        { targetProjectId, baselineReportId: request.baselineReportId, candidateReportId: request.candidateReportId },
        client,
      )
      return { kind: request.kind, comparison, items: [] }
    } catch (error) {
      if (error instanceof ServiceError && error.code === 'NOT_FOUND') return { kind: 'CLARIFY' as const, items: [] }
      throw error
    }
  }
  const reports = await client.report.findMany({
    where: { targetProjectId, testRun: { targetProjectId } },
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: {
      id: true,
      createdAt: true,
      testRun: { select: { id: true, name: true, status: true, result: true, evidenceHealth: true } },
    },
  })
  const items = reports.map(report => ({
    id: report.id,
    name: report.testRun.name,
    status: report.testRun.status,
    result: report.testRun.result,
    evidenceHealth: report.testRun.evidenceHealth,
    createdAt: report.createdAt,
    href: withProjectScope(`/reports/${encodeURIComponent(report.id)}`, targetProjectId),
  }))
  if (request.kind === 'RECENT') return { kind: 'RECENT' as const, items }
  if (reports.length < 2) return { kind: 'COMPARE_LATEST' as const, items, comparison: null }
  return {
    kind: 'COMPARE_LATEST' as const,
    items,
    comparison: await compareProjectReports(
      { targetProjectId, baselineReportId: reports[1].id, candidateReportId: reports[0].id },
      client,
    ),
  }
}
