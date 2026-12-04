import { Prisma } from '@prisma/client'
import { encodeCleanPublicationBindingV2 } from '@/lib/quality-journey/first-publication-binding-v2'
import { isSharedResourceDigest, isSharedResourceId } from '@/lib/quality-journey/shared-resource-contract'

type Identity = {
  targetProjectId: string
  requestId: string
  requestHash: string
  draftId: string
  draftVersion: number
  suiteId: string
}

type Stored = Identity & {
  id: string
  testCaseId: string
  proofDigest: string
  proofProjectId: string
  proofDraftId: string
  proofDraftVersion: number
  proofSuiteId: string
  kind: string
  moduleId: string
  releaseManifestDigest: string
  suiteGuardDigest: string
  moduleGuardDigest: string
  bindingJson: string
  guardSetJson: string
}

/** Historical receipt attribution only. A valid stored observation cannot enable V1 or V2 effects. */
export async function inspectStoredFirstPublicationV2(
  tx: Prisma.TransactionClient,
  input: Identity,
  expectedReleaseManifestDigest?: string,
) {
  const { targetProjectId, requestId, requestHash, draftId, draftVersion, suiteId } = input
  if (
    ![targetProjectId, requestId, draftId, suiteId].every(isSharedResourceId) ||
    !isSharedResourceDigest(requestHash) ||
    !Number.isSafeInteger(draftVersion) ||
    draftVersion < 1
  )
    return { status: 'conflict' } as const
  const [row, extra] = await tx.$queryRaw<Stored[]>`
    SELECT r.id, r.targetProjectId, r.requestId, r.requestHash, r.draftId,
      CAST(r.draftVersion AS INTEGER) AS draftVersion, r.suiteId, r.testCaseId, r.proofDigest,
      p.targetProjectId AS proofProjectId, p.draftId AS proofDraftId, p.draftVersion AS proofDraftVersion,
      p.suiteId AS proofSuiteId, p.kind, p.moduleId, p.releaseManifestDigest,
      p.suiteGuardDigest, p.moduleGuardDigest, p.bindingJson, p.guardSetJson
    FROM ScenarioDraftPublicationReceiptV2 r
    LEFT JOIN FirstPublicationProofV2 p ON p.digest=r.proofDigest
    WHERE r.targetProjectId=${targetProjectId}
      AND (r.requestId=${requestId} OR (r.draftId=${draftId} AND r.draftVersion=${draftVersion}))
    LIMIT 2
  `
  if (!row) return { status: 'missing' } as const
  if (
    extra ||
    row.requestId !== requestId ||
    row.requestHash !== requestHash ||
    row.draftId !== draftId ||
    Number(row.draftVersion) !== draftVersion ||
    row.suiteId !== suiteId
  )
    return { status: 'conflict' } as const
  return verifyStoredPublication(row, expectedReleaseManifestDigest)
}

function verifyStoredPublication(row: Stored, expectedReleaseManifestDigest?: string) {
  const { targetProjectId, draftId, draftVersion: rawVersion, suiteId } = row
  const draftVersion = Number(rawVersion)
  try {
    if (expectedReleaseManifestDigest !== undefined && row.releaseManifestDigest !== expectedReleaseManifestDigest)
      return { status: 'conflict' } as const
    if (
      row.kind !== 'JOURNEY_FREE_V2' ||
      row.proofProjectId !== targetProjectId ||
      row.proofDraftId !== draftId ||
      Number(row.proofDraftVersion) !== draftVersion ||
      row.proofSuiteId !== suiteId ||
      !isSharedResourceId(row.testCaseId) ||
      !isSharedResourceId(row.id)
    )
      throw new Error('Invalid receipt identity')
    const body = JSON.parse(row.bindingJson)
    const guards = JSON.parse(row.guardSetJson) as Parameters<typeof encodeCleanPublicationBindingV2>[0]['guards']
    const encoded = encodeCleanPublicationBindingV2({
      ...body,
      projectId: targetProjectId,
      draftId,
      draftVersion,
      suiteId,
      releaseManifestDigest: row.releaseManifestDigest,
      guards,
    })
    if (
      encoded.body !== row.bindingJson ||
      encoded.digest !== row.proofDigest ||
      !guards.some(
        guard =>
          guard.kind === 'TEST_SUITE' && guard.resourceId === suiteId && guard.coverageDigest === row.suiteGuardDigest,
      ) ||
      !guards.some(
        guard =>
          guard.kind === 'MODULE' &&
          guard.resourceId === row.moduleId &&
          guard.coverageDigest === row.moduleGuardDigest,
      )
    )
      throw new Error('Invalid retained proof')
    return { status: 'recorded_unqualified', receiptId: row.id, testCaseId: row.testCaseId } as const
  } catch {
    return { status: 'corrupt' } as const
  }
}

/** Presentation-only projection of the exact current draft revision. Stored receipts confer no write authority. */
export async function listCurrentDraftPublications(
  db: Prisma.TransactionClient,
  projectId: string,
  filter: { draftId?: string; suiteId?: string },
) {
  const rows = await db.$queryRaw<(Stored & { liveCaseId: string | null })[]>`
    SELECT r.id, r.targetProjectId, r.requestId, r.requestHash, r.draftId,
      CAST(r.draftVersion AS INTEGER) AS draftVersion, r.suiteId, r.testCaseId, r.proofDigest,
      p.targetProjectId AS proofProjectId, p.draftId AS proofDraftId, p.draftVersion AS proofDraftVersion,
      p.suiteId AS proofSuiteId, p.kind, p.moduleId, p.releaseManifestDigest,
      p.suiteGuardDigest, p.moduleGuardDigest, p.bindingJson, p.guardSetJson,
      c.id AS liveCaseId
    FROM ScenarioDraftPublicationReceiptV2 r
    JOIN AuthoringScenarioDraft d ON d.id=r.draftId AND d.targetProjectId=r.targetProjectId
      AND d.version=r.draftVersion AND d.suiteId=r.suiteId
    LEFT JOIN FirstPublicationProofV2 p ON p.digest=r.proofDigest
    LEFT JOIN TestCase c ON c.id=r.testCaseId AND c.targetProjectId=r.targetProjectId AND c.archivedAt IS NULL
    WHERE r.targetProjectId=${projectId}
      ${filter.draftId ? Prisma.sql`AND d.id=${filter.draftId}` : Prisma.empty}
      ${filter.suiteId ? Prisma.sql`AND d.suiteId=${filter.suiteId}` : Prisma.empty}
  `
  const publications = new Map<string, { version: number; caseId: string | null }>()
  for (const row of rows) {
    if (verifyStoredPublication(row).status === 'recorded_unqualified') {
      publications.set(row.draftId, { version: Number(row.draftVersion), caseId: row.liveCaseId })
    }
  }
  return publications
}
