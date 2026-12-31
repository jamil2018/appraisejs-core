import { createHash } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { readNativeQualificationResult } from '@/lib/engine-native/result'

const closureSchema = z
  .object({
    kind: z.literal('group_exit_observed'),
    groupId: z.number().int().positive(),
    observedAt: z.iso.datetime(),
    supervisorProtocol: z.literal('appraise.owned-supervisor/v1'),
    runtimeBrowserCleanup: z.literal('CLOSE_ACKNOWLEDGED'),
  })
  .strict()

export async function readLatestNativeQualification(client: PrismaClient, projectId: string, caseId: string) {
  const row = await client.engineNativeQualificationReceipt.findFirst({
    where: { targetProjectId: projectId, caseId },
    orderBy: { startedAt: 'desc' },
  })
  if (!row) return null
  if (row.status !== 'COMPLETED')
    return {
      id: row.id,
      status: row.status,
      result: null,
      message: row.errorMessage ?? 'Native qualification has no completed receipt.',
    }
  try {
    const repository = new EngineNativeArtifactRepository(client)
    const engine = z.enum(['playwright', 'selenium']).parse(row.engine)
    const retained = await repository.read({ projectId, engine, artifactHash: row.artifactHash })
    const closure = closureSchema.parse(JSON.parse(row.closureJson ?? 'null'))
    if (!row.reportText || !row.reportHash || !row.resultJson || !row.receiptHash || !row.completedAt)
      throw Error('Incomplete native qualification receipt.')
    const hash =
      'sha256:' +
      createHash('sha256')
        .update(
          canonicalContractJson({
            id: row.id,
            artifactHash: row.artifactHash,
            executableHash: retained.artifact.executableHash,
            engine,
            environmentId: row.environmentId,
            fixtureOrigin: row.fixtureOrigin,
            exitCode: row.exitCode,
            reportHash: row.reportHash,
            closure,
          }),
        )
        .digest('hex')
    if (hash !== row.receiptHash) throw Error('Native qualification receipt changed.')
    const result = await readNativeQualificationResult({
      repository,
      projectId,
      result: {
        artifactHash: row.artifactHash,
        executableHash: retained.artifact.executableHash,
        engine,
        exitCode: row.exitCode,
        reportText: row.reportText,
        reportHash: row.reportHash,
        closure,
      },
    })
    if (canonicalContractJson(result) !== canonicalContractJson(JSON.parse(row.resultJson)))
      throw Error('Native qualification result changed.')
    return { id: row.id, status: 'COMPLETED', result, message: null }
  } catch {
    return {
      id: row.id,
      status: 'ERROR',
      result: null,
      message: 'Retained native qualification evidence could not be verified.',
    }
  }
}
