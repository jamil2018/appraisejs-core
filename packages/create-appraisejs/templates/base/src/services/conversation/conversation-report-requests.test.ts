import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'

import { answerConversationReportRequest, parseConversationReportRequest } from './conversation-report-requests'

describe('conversation report requests', () => {
  it('reads a bounded project-scoped list and carries links back to the same project', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'report-1',
        createdAt: new Date('2026-01-01'),
        testRun: { id: 'run-1', name: 'Observed run', status: 'COMPLETED', result: 'FAILED', evidenceHealth: 'valid' },
      },
    ])
    const client = { report: { findMany } } as unknown as PrismaClient
    const result = await answerConversationReportRequest('project-1', { kind: 'RECENT' }, client)
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { targetProjectId: 'project-1', testRun: { targetProjectId: 'project-1' } },
        take: 5,
      }),
    )
    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'report-1',
        result: 'FAILED',
        evidenceHealth: 'valid',
        href: '/reports/report-1?project=project-1',
      }),
    ])
  })

  it('clarifies an explicit inaccessible pair without falling back to recent reports', async () => {
    const findMany = vi.fn().mockResolvedValue([])
    const client = { report: { findMany } } as unknown as PrismaClient
    const result = await answerConversationReportRequest(
      'project-1',
      {
        kind: 'COMPARE_SELECTED',
        baselineReportId: 'Case-Sensitive-ID',
        candidateReportId: 'unresolved',
      },
      client,
    )
    expect(result).toEqual({ kind: 'CLARIFY', items: [] })
    expect(findMany).toHaveBeenCalledTimes(1)
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['Case-Sensitive-ID', 'unresolved'] },
          targetProjectId: 'project-1',
          testRun: { targetProjectId: 'project-1' },
        },
      }),
    )
  })

  it('recognizes only grounded report intents', () => {
    expect(parseConversationReportRequest('Compare latest reports')).toEqual({ kind: 'COMPARE_LATEST' })
    expect(parseConversationReportRequest('Compare reports A-2 and b-1')).toEqual({
      kind: 'COMPARE_SELECTED',
      baselineReportId: 'A-2',
      candidateReportId: 'b-1',
    })
    expect(parseConversationReportRequest('Compare reports A-2 and A-2')).toEqual({ kind: 'CLARIFY' })
    expect(parseConversationReportRequest('How should I compare reports?')).toBeNull()
    expect(parseConversationReportRequest('Export all secret reports')).toBeNull()
  })
})
