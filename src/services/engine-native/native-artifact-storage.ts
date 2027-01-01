import type { EngineNativeQualificationReceipt, Prisma, PrismaClient } from '@prisma/client'
import type { SealedNativeArtifact } from '@/lib/engine-native/artifact'
import { createHash } from 'node:crypto'
import {
  nativeArtifactManifestHash,
  validateNativeArtifactManifest,
  type NativeArtifactDescriptor,
  type RetainedNativeRunArtifact,
} from './native-artifact-custody'

type NativeResult = { cases: Array<{ caseId: string; steps: Array<{ stepId: string; status: string }> }> }
const invalid = () => Error('Native staged artifact storage does not match its exact retained evidence.')
const hash = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const key = (caseId: string, stepId: string) => JSON.stringify([caseId, stepId])

/** Store already verified, bounded bytes and their exact report-step join in
 * the same transaction as the authoritative native result. */
export async function persistNativeRunArtifacts(
  tx: Prisma.TransactionClient,
  input: {
    receipt: EngineNativeQualificationReceipt
    retained: SealedNativeArtifact
    result: NativeResult
    artifacts: RetainedNativeRunArtifact[]
    reportSteps: Map<string, string>
  },
) {
  const { receipt, retained, result, artifacts, reportSteps } = input
  if (
    receipt.artifactHash !== retained.artifactHash ||
    receipt.targetProjectId !== retained.artifact.projectId ||
    receipt.artifactManifestHash !== nativeArtifactManifestHash(artifacts)
  )
    throw invalid()
  const expected = validateNativeArtifactManifest(
    retained,
    result,
    artifacts.map(({ bytes, ...metadata }) => {
      void bytes
      return metadata
    }),
  )
  if (expected.length !== artifacts.length) throw invalid()
  if (await tx.engineNativeRunArtifact.count({ where: { qualificationReceiptId: receipt.id } })) throw invalid()
  for (const artifact of artifacts) {
    const reportStepId = reportSteps.get(key(artifact.caseId, artifact.stepId))
    if (!reportStepId || artifact.bytes.length !== artifact.size || hash(artifact.bytes) !== artifact.sha256)
      throw invalid()
    const { bytes, ...descriptor } = artifact
    await tx.engineNativeRunArtifact.create({
      data: {
        ...descriptor,
        bytes: new Uint8Array(bytes),
        qualificationReceiptId: receipt.id,
        targetProjectId: receipt.targetProjectId,
        reportStepId,
      },
    })
  }
}

/** Historical retrieval is exact raw native evidence + DB-owned byte copies,
 * never live browser output or arbitrary host paths. */
export async function verifyStoredNativeRunArtifacts(
  client: Pick<PrismaClient, 'engineNativeRunArtifact' | '$queryRaw'>,
  receipt: EngineNativeQualificationReceipt,
  retained: SealedNativeArtifact,
  result: NativeResult,
  descriptors: NativeArtifactDescriptor[] | undefined,
) {
  const rows = await client.engineNativeRunArtifact.findMany({
    where: { qualificationReceiptId: receipt.id },
    select: {
      id: true,
      targetProjectId: true,
      artifactId: true,
      caseId: true,
      stepId: true,
      kind: true,
      relativePath: true,
      fileName: true,
      size: true,
      sha256: true,
      reportStepId: true,
      reportStep: {
        select: {
          matchLocation: true,
          reportScenario: {
            select: {
              cucumberId: true,
              reportFeature: { select: { report: { select: { testRunId: true, targetProjectId: true } } } },
            },
          },
        },
      },
    },
  })
  if (!receipt.artifactManifestHash) {
    // Historical artifacts without receipt capability cannot be relabelled as
    // verified staged evidence, nor can new unbound rows become valid.
    if (rows.length || descriptors !== undefined) throw invalid()
    return [] as Array<NativeArtifactDescriptor & { bytes: Buffer; reportStepId: string }>
  }
  if (!descriptors) throw invalid()
  const expected = validateNativeArtifactManifest(retained, result, descriptors)
  if (
    receipt.artifactHash !== retained.artifactHash ||
    receipt.targetProjectId !== retained.artifact.projectId ||
    receipt.artifactManifestHash !== nativeArtifactManifestHash(expected) ||
    rows.length !== expected.length
  )
    throw invalid()
  return Promise.all(
    expected.map(async descriptor => {
      const row = rows.find(r => r.artifactId === descriptor.artifactId)
      if (
        !row ||
        row.targetProjectId !== receipt.targetProjectId ||
        row.caseId !== descriptor.caseId ||
        row.stepId !== descriptor.stepId ||
        row.kind !== descriptor.kind ||
        row.relativePath !== descriptor.relativePath ||
        row.fileName !== descriptor.fileName ||
        row.size !== descriptor.size ||
        row.sha256 !== descriptor.sha256 ||
        !row.reportStepId ||
        !row.reportStep ||
        row.reportStep.matchLocation !== 'native:' + descriptor.stepId ||
        row.reportStep.reportScenario.cucumberId !== descriptor.caseId ||
        row.reportStep.reportScenario.reportFeature.report.testRunId !== receipt.testRunId ||
        row.reportStep.reportScenario.reportFeature.report.targetProjectId !== receipt.targetProjectId
      )
        throw invalid()
      // Query the actual BLOB only if SQLite confirms its length in the same
      // statement; a corrupt extra row cannot trigger an unbounded file read.
      const stored = await client.$queryRaw<
        Array<{ bytes: Uint8Array | null }>
      >`SELECT CASE WHEN length("bytes") = ${descriptor.size} THEN "bytes" ELSE NULL END AS "bytes" FROM "EngineNativeRunArtifact" WHERE "id" = ${row.id}`
      if (stored.length !== 1 || !stored[0].bytes) throw invalid()
      const bytes = Buffer.from(stored[0].bytes)
      if (bytes.length !== descriptor.size || hash(bytes) !== descriptor.sha256) throw invalid()
      return { ...descriptor, bytes, reportStepId: row.reportStepId }
    }),
  )
}
