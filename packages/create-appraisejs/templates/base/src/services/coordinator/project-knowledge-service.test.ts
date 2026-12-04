import type { PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'

import { qualityJourneyContractVersion } from '@/lib/quality-journey/contracts'
import { getProjectKnowledgeRequirements, listProjectKnowledgeRequirements } from './project-knowledge-service'

const charter = {
  schemaVersion: qualityJourneyContractVersion,
  charterId: 'charter-1',
  analysisRevisionId: 'revision-1',
  journeyId: 'journey-1',
  targetProjectId: 'project-1',
  cycleId: 'cycle-1',
  requirementRevisionId: 'requirement-revision-1',
  objectives: ['Guest checkout succeeds'],
  scope: { included: ['Guest checkout'], excluded: [] },
  actors: ['Shopper'],
  requirements: [{ requirementId: 'REQ-1', statement: 'Confirmation includes an order number', sourceRefs: ['Brief'] }],
  obligations: [
    {
      obligationId: 'OB-1',
      requirementId: 'REQ-1',
      statement: 'Inspect confirmation',
      acceptanceSignals: ['Order number shown'],
    },
  ],
  constraints: [],
  assumptions: [],
  risks: [],
  acceptanceSignals: ['Purchase completes'],
  retiredRequirementIds: [],
  questions: [],
  resolvedQuestionAnswerIds: [],
}

function client(artifactJson = JSON.stringify(charter), rowId = 'revision-1') {
  const row = {
    id: rowId,
    artifactRevisionId: 'revision-1',
    journeyId: 'journey-1',
    targetProjectId: 'project-1',
    revision: 1,
    createdAt: new Date('2026-11-30T00:00:00.000Z'),
    artifact: { artifactJson },
    publication: { publishedAt: new Date('2026-11-30T00:00:00.000Z') },
    decision: { decision: 'APPROVED' },
    journey: { revisions: [{ contentJson: JSON.stringify({ objective: 'Guest checkout' }) }] },
  }
  const findFirst = vi.fn(async (args: { where: { targetProjectId: string } }) =>
    args.where.targetProjectId === 'project-1' ? row : null,
  )
  const findMany = vi.fn(async (args: { where: { targetProjectId: string } }) =>
    args.where.targetProjectId === 'project-1' ? [row] : [],
  )
  const count = vi.fn(async (args: { where: { targetProjectId: string } }) =>
    args.where.targetProjectId === 'project-1' ? 1 : 0,
  )
  return {
    prisma: { qualityJourneyAnalysisRevision: { findFirst, findMany, count } } as unknown as PrismaClient,
    findFirst,
    findMany,
  }
}

describe('project knowledge requirements', () => {
  it('projects validated requirement structure from a saved Journey revision', async () => {
    const { prisma } = client()
    const detail = await getProjectKnowledgeRequirements(
      { targetProjectId: 'project-1', revisionId: 'revision-1' },
      prisma,
    )
    expect(detail).toMatchObject({
      journeyTitle: 'Guest checkout',
      status: 'Approved',
      charter: { requirements: [{ requirementId: 'REQ-1', statement: 'Confirmation includes an order number' }] },
    })
    const list = await listProjectKnowledgeRequirements({ targetProjectId: 'project-1' }, prisma)
    expect(list).toMatchObject({ total: 1, entries: [{ id: 'revision-1', requirementCount: 1 }] })
  })

  it('scopes the detail lookup to the selected project', async () => {
    const { prisma, findFirst } = client()
    await expect(
      getProjectKnowledgeRequirements({ targetProjectId: 'project-2', revisionId: 'revision-1' }, prisma),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ targetProjectId: 'project-2' }) }),
    )
  })

  it('accepts a saved row ID distinct from the charter revision ID', async () => {
    const { prisma } = client(JSON.stringify(charter), 'saved-row-1')
    const detail = await getProjectKnowledgeRequirements(
      { targetProjectId: 'project-1', revisionId: 'saved-row-1' },
      prisma,
    )
    expect(detail).toMatchObject({ id: 'saved-row-1', charter: { analysisRevisionId: 'revision-1' } })
  })

  it('keeps incomplete historical revisions listed and linked', async () => {
    const { prisma } = client('{"objectives":[]}', 'legacy-row-1')
    const list = await listProjectKnowledgeRequirements({ targetProjectId: 'project-1' }, prisma)
    expect(list.entries[0]).toMatchObject({
      id: 'legacy-row-1',
      available: false,
      requirementCount: null,
      journeyTitle: 'Guest checkout',
    })
    const detail = await getProjectKnowledgeRequirements(
      { targetProjectId: 'project-1', revisionId: 'legacy-row-1' },
      prisma,
    )
    expect(detail).toMatchObject({ id: 'legacy-row-1', revision: 1, charter: null })
  })
})
