import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { testCaseSchema } from '../../src/constants/form-opts/test-case-form-opts'
import { scenarioDraftContentSchema } from '../../src/lib/authoring-scenario-draft'
import { ServiceError } from '../../src/services/shared/errors'
import { createTestCaseFromInputInTransaction } from '../../src/services/test-case/test-case-service'
import { contendSharedResourceDomainsForJourneyCreation } from '../../src/services/coordinator/quality-journey-shared-resource-guard-service'

type Selection = { projectId: string; draftId: string; draftVersion: number; suiteId: string }
type Review = Selection & { reviewHash: string }

async function loadPublication(db: Prisma.TransactionClient, { projectId, draftId, draftVersion, suiteId }: Selection) {
  const draft = await db.authoringScenarioDraft.findFirst({ where: { id: draftId, targetProjectId: projectId } })
  const suite = await db.testSuite.findFirst({
    where: {
      id: suiteId,
      targetProjectId: projectId,
      archivedAt: null,
      module: { targetProjectId: projectId, archivedAt: null },
    },
    select: { id: true, name: true, updatedAt: true, module: { select: { id: true, name: true, updatedAt: true } } },
  })
  if (!draft || !suite || draft.suiteId !== suiteId)
    throw new ServiceError('The exact draft and its active suite were not found in this project.', 'NOT_FOUND', 404)
  if (draft.version !== draftVersion) throw new ServiceError('The draft changed after review.', 'CONFLICT', 409)
  const content = scenarioDraftContentSchema.parse(JSON.parse(draft.contentJson))
  return {
    input: testCaseSchema.parse({ ...content, testSuiteIds: [suiteId] }),
    reviewHash:
      'sha256:' +
      createHash('sha256')
        .update(
          JSON.stringify([
            'appraise.first-publication-rehearsal/v1',
            projectId,
            draftId,
            draftVersion,
            draft.contentJson,
            suite,
          ]),
        )
        .digest('hex'),
  }
}

export async function inspectDraftPublication(db: Prisma.TransactionClient, selection: Selection): Promise<Review> {
  return { ...selection, reviewHash: (await loadPublication(db, selection)).reviewHash }
}

/** Repository test tooling. Even a successful guarded write is deliberately rolled back. */
export async function rehearseDraftPublication(db: PrismaClient, review: Review) {
  const rollback = new Error('Discard the entire publication rehearsal')
  try {
    await db.$transaction(async tx => {
      const { input, reviewHash } = await loadPublication(tx, review)
      if (reviewHash !== review.reviewHash)
        throw new ServiceError('The draft or suite changed after review.', 'CONFLICT', 409)
      await contendSharedResourceDomainsForJourneyCreation(tx, review.projectId)
      await createTestCaseFromInputInTransaction(tx, input, review.projectId)
      throw rollback
    })
  } catch (error) {
    if (error === rollback) return { outcome: 'ROLLED_BACK' } as const
    throw error
  }
  throw new Error('Publication rehearsal cannot commit')
}
