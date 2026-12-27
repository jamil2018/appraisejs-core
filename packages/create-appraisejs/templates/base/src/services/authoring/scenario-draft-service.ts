import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import prisma from '@/config/db-config'
import {
  publishManualScenarioDraftSchema,
  saveScenarioDraftSchema,
  scenarioDraftContentSchema,
} from '@/lib/authoring-scenario-draft'
import { ServiceError } from '@/services/shared/errors'
import { listCurrentDraftPublications } from './first-publication-v2-reader'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { testCaseSchema } from '@/constants/form-opts/test-case-form-opts'

function suiteScope(targetProjectId: string) {
  return { targetProjectId, archivedAt: null, module: { targetProjectId, archivedAt: null } }
}

async function activeSuite(db: Prisma.TransactionClient, projectId: string, id: string, moduleId?: string) {
  return db.testSuite.findFirst({
    where: { ...suiteScope(projectId), id, moduleId },
    select: {
      id: true,
      name: true,
      moduleId: true,
      updatedAt: true,
      module: { select: { name: true, updatedAt: true } },
    },
  })
}

function scopedDraft(db: Prisma.TransactionClient, targetProjectId: string, id: string) {
  return db.authoringScenarioDraft.findFirst({ where: { id, targetProjectId } })
}

export async function getScenarioDraft(projectId: string, draftId: string, db: Prisma.TransactionClient = prisma) {
  const draft = await scopedDraft(db, projectId, draftId)
  if (!draft) return null
  const manual = await db.authoringScenarioPublication.findUnique({
    where: { targetProjectId_draftId: { targetProjectId: projectId, draftId } },
  })
  const publications = await listCurrentDraftPublications(db, projectId, { draftId })
  const publication = publications.get(draft.id)
  return {
    publication: manual
      ? {
          version: manual.draftVersion,
          caseId:
            (
              await db.testCase.findFirst({
                where: { id: manual.testCaseId, targetProjectId: projectId, archivedAt: null },
                select: { id: true },
              })
            )?.id ?? null,
        }
      : publication?.version === draft.version
        ? publication
        : undefined,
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
  const manual = await prisma.authoringScenarioPublication.findMany({
    where: { targetProjectId: projectId, draftId: { in: rows.map(row => row.id) } },
    select: { draftId: true, draftVersion: true, testCaseId: true },
  })
  const manualCases = await prisma.testCase.findMany({
    where: { targetProjectId: projectId, id: { in: manual.map(row => row.testCaseId) }, archivedAt: null },
    select: { id: true },
  })
  const liveManualCases = new Set(manualCases.map(row => row.id))
  const manualByDraft = new Map(manual.map(row => [row.draftId, row]))
  const publications = await listCurrentDraftPublications(prisma, projectId, { suiteId })
  return rows.map(row => {
    const published = manualByDraft.get(row.id)
    return {
      id: row.id,
      publication: published
        ? {
            version: published.draftVersion,
            caseId: liveManualCases.has(published.testCaseId) ? published.testCaseId : null,
          }
        : publications.get(row.id)?.version === row.version
          ? publications.get(row.id)
          : undefined,
      title: scenarioDraftContentSchema.parse(JSON.parse(row.contentJson)).title,
    }
  })
}

export async function persistScenarioDraft(value: unknown, client = prisma) {
  const input = saveScenarioDraftSchema.parse(value)
  const { projectId, content } = input
  const json = JSON.stringify(content)
  if (input.kind === 'update') {
    const where = { id: input.draftId, targetProjectId: projectId }
    if (
      await client.authoringScenarioPublication.findUnique({
        where: { targetProjectId_draftId: { targetProjectId: projectId, draftId: input.draftId } },
      })
    )
      throw new ServiceError('This draft is published. Open the scenario to edit it.', 'CONFLICT', 409)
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

type PublicationSelection = Readonly<{ projectId: string; draftId: string; draftVersion: number; suiteId: string }>

function publicationRefusal(message: string): never {
  throw new ServiceError(message, 'CONFLICT', 409)
}

function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function currentPublicationReview(db: Prisma.TransactionClient, selection: PublicationSelection) {
  const { projectId, draftId, draftVersion, suiteId } = selection
  const [draft, suite, published, signedPublication] = await Promise.all([
    scopedDraft(db, projectId, draftId),
    activeSuite(db, projectId, suiteId),
    db.authoringScenarioPublication.findUnique({
      where: { targetProjectId_draftId: { targetProjectId: projectId, draftId } },
    }),
    db.scenarioDraftPublicationReceiptV2.findFirst({ where: { targetProjectId: projectId, draftId } }),
  ])
  if (published || signedPublication) publicationRefusal('This draft is already published.')
  if (!draft || draft.version !== draftVersion || draft.suiteId !== suiteId || !suite)
    publicationRefusal('The saved draft or its suite changed. Refresh the review.')
  const content = scenarioDraftContentSchema.parse(JSON.parse(draft.contentJson))
  const reviewHash = hash({
    protocol: 'MANUAL_AUTHORING_PUBLICATION_REVIEW_V1',
    selection,
    contentJson: draft.contentJson,
    suite: {
      id: suite.id,
      name: suite.name,
      updatedAt: suite.updatedAt.toISOString(),
      moduleId: suite.moduleId,
      moduleName: suite.module.name,
      moduleUpdatedAt: suite.module.updatedAt.toISOString(),
    },
  })
  return { selection, content, suite, reviewHash }
}

export async function reviewManualScenarioDraft(projectId: string, draftId: string, client = prisma) {
  const draft = await scopedDraft(client, projectId, draftId)
  if (!draft) throw new ServiceError('Scenario draft not found.', 'NOT_FOUND', 404)
  return client.$transaction(tx =>
    currentPublicationReview(tx, {
      projectId,
      draftId,
      draftVersion: draft.version,
      suiteId: draft.suiteId,
    }),
  )
}

async function replayManualPublication(
  tx: Prisma.TransactionClient,
  selection: PublicationSelection & Readonly<{ requestId: string; requestHash: string }>,
) {
  const { projectId, draftId, requestId, requestHash } = selection
  const [byRequest, byDraft] = await Promise.all([
    tx.authoringScenarioPublication.findUnique({
      where: { targetProjectId_requestId: { targetProjectId: projectId, requestId } },
    }),
    tx.authoringScenarioPublication.findUnique({
      where: { targetProjectId_draftId: { targetProjectId: projectId, draftId } },
    }),
  ])
  if (!byRequest && !byDraft) return null
  if (byRequest?.id !== byDraft?.id || byDraft?.requestHash !== requestHash)
    publicationRefusal('This draft was already published with a different request. Refresh the draft.')
  return { caseId: byDraft.testCaseId, version: byDraft.draftVersion }
}

export async function publishManualScenarioDraft(
  input: PublicationSelection & Readonly<{ requestId: string; reviewHash: string }>,
  client = prisma,
) {
  const { projectId, draftId, draftVersion, suiteId, requestId, reviewHash } =
    publishManualScenarioDraftSchema.parse(input)
  const requestHash = hash({ projectId, draftId, draftVersion, suiteId, requestId, reviewHash })
  return client.$transaction(async tx => {
    // Take SQLite's write position before checking the receipt and the reviewed snapshot.
    await tx.$executeRaw`UPDATE "TargetProject" SET "id"="id" WHERE "id"=${projectId} AND 0`
    const replay = await replayManualPublication(tx, {
      projectId,
      draftId,
      draftVersion,
      suiteId,
      requestId,
      requestHash,
    })
    if (replay) return replay
    const review = await currentPublicationReview(tx, { projectId, draftId, draftVersion, suiteId })
    if (review.reviewHash !== reviewHash) publicationRefusal('The saved review changed. Refresh it before publishing.')
    if (review.content.steps.length === 0)
      throw new ServiceError('Add and save at least one ready step before publishing.', 'VALIDATION', 400)
    const created = await createTestCaseFromInputInTransaction(
      tx,
      testCaseSchema.parse({ ...review.content, testSuiteIds: [suiteId] }),
      projectId,
    )
    await tx.authoringScenarioPublication.create({
      data: {
        id: randomUUID(),
        targetProjectId: projectId,
        requestId,
        requestHash,
        draftId,
        draftVersion,
        suiteId,
        reviewHash,
        testCaseId: created.id,
      },
    })
    return { caseId: created.id, version: draftVersion }
  })
}
