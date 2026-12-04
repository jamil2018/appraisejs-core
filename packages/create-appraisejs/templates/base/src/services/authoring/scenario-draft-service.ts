import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import prisma from '@/config/db-config'
import { saveScenarioDraftSchema, scenarioDraftContentSchema } from '@/lib/authoring-scenario-draft'
import { ServiceError } from '@/services/shared/errors'
import { listCurrentDraftPublications } from './first-publication-v2-reader'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'

function suiteScope(targetProjectId: string) {
  return { targetProjectId, archivedAt: null, module: { targetProjectId, archivedAt: null } }
}

async function activeSuite(db: Prisma.TransactionClient, projectId: string, id: string, moduleId?: string) {
  return db.testSuite.findFirst({
    where: { ...suiteScope(projectId), id, moduleId },
    select: { id: true, name: true, moduleId: true, module: { select: { name: true } } },
  })
}

function scopedDraft(db: Prisma.TransactionClient, targetProjectId: string, id: string) {
  return db.authoringScenarioDraft.findFirst({ where: { id, targetProjectId } })
}

export async function getScenarioDraft(projectId: string, draftId: string, db: Prisma.TransactionClient = prisma) {
  const draft = await scopedDraft(db, projectId, draftId)
  if (!draft) return null
  const publications = await listCurrentDraftPublications(db, projectId, { draftId })
  const publication = publications.get(draft.id)
  return {
    publication: publication?.version === draft.version ? publication : undefined,
    id: draft.id,
    suiteId: draft.suiteId,
    suite: await activeSuite(db, projectId, draft.suiteId),
    version: draft.version,
    content: scenarioDraftContentSchema.parse(JSON.parse(draft.contentJson)),
  }
}

export async function listScenarioDrafts(projectId: string, suiteId?: string) {
  const rows = await prisma.authoringScenarioDraft.findMany({
    where: { targetProjectId: projectId, suiteId },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: { id: true, version: true, contentJson: true },
  })
  if (!rows.length) return []
  const publications = await listCurrentDraftPublications(prisma, projectId, { suiteId })
  return rows.map(row => ({
    id: row.id,
    publication: publications.get(row.id)?.version === row.version ? publications.get(row.id) : undefined,
    title: scenarioDraftContentSchema.parse(JSON.parse(row.contentJson)).title,
  }))
}

export async function persistScenarioDraft(value: unknown, client = prisma) {
  const input = saveScenarioDraftSchema.parse(value)
  const { projectId, content } = input
  const json = JSON.stringify(content)
  if (input.kind === 'update') {
    const where = { id: input.draftId, targetProjectId: projectId }
    const changed = await client.authoringScenarioDraft.updateMany({
      where: { ...where, version: input.version },
      data: { contentJson: json, version: { increment: 1 } },
    })
    if (changed.count === 1) return { id: input.draftId, version: input.version + 1 }
    const saved = await scopedDraft(client, projectId, input.draftId)
    if (!saved) throw new ServiceError('Scenario draft not found.', 'NOT_FOUND', 404)
    if (saved.version === input.version + 1 && saved.contentJson === json)
      return { id: saved.id, version: saved.version }
    throw new ServiceError('This draft changed. Reopen it before saving again.', 'CONFLICT', 409)
  }

  const key = { targetProjectId: projectId, requestId: input.requestId }
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  async function replay(db: Prisma.TransactionClient) {
    const draft = await db.authoringScenarioDraft.findUnique({ where: { targetProjectId_requestId: key } })
    if (!draft) return null
    if (draft.createHash !== requestHash)
      throw new ServiceError(
        'This draft save was already used for different content. Reopen the draft before editing.',
        'CONFLICT',
        409,
      )
    return { id: draft.id, version: draft.version }
  }

  try {
    return await client.$transaction(async tx => {
      const saved = await replay(tx)
      if (saved) return saved
      let suiteId
      if (input.suite.kind === 'existing') {
        const suite = await activeSuite(tx, projectId, input.suite.id, input.moduleId)
        if (!suite) throw new ServiceError('Select an active suite in this project and module.', 'VALIDATION', 400)
        suiteId = suite.id
      } else {
        if (!input.moduleId) throw new ServiceError('Select a module for the new suite.', 'VALIDATION', 400)
        const suite = await createTestSuiteInTransaction(
          tx,
          { name: input.suite.name, moduleId: input.moduleId },
          projectId,
        )
        suiteId = suite.id
      }
      return tx.authoringScenarioDraft.create({
        data: { ...key, suiteId, createHash: requestHash, contentJson: json },
        select: { id: true, version: true },
      })
    })
  } catch (error) {
    // SQLite may report write contention before the unique key is visible to this transaction.
    const saved = await replay(client)
    if (saved) return saved
    throw error
  }
}
