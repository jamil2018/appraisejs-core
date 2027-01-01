import { readSessionManifest, sessionIdentityApproval } from '@/lib/engine-native/native-session-artifact-support'
import { readNativeApiClientManifest, apiClientIdentityApproval } from '@/lib/engine-native/native-api-client-contract'
import {
  isNativeHttpsPolicyScope,
  isNativeJourneyPermissionScope,
  isNativeDirectHttpsPolicyScope,
  isNativeDirectSessionScope,
} from '@/lib/engine-native/managed-policy-scope'
import { createHash } from 'node:crypto'
import {
  nativeCredentialLoginScopeForEngine,
  isNativeCredentialLoginScope,
} from '@/lib/engine-native/credential-login-scope'
import type { PrismaClient, EngineNativeQualificationReceipt } from '@prisma/client'
import { z } from 'zod'
import { independentNativeTargetScope, readIndependentNativeTargetReview } from '@/lib/engine-native/independent-target'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import type { SealedNativeArtifact } from '@/lib/engine-native/artifact'
import {
  readNativeCredentialProof,
  isNativeCredentialScope,
  nativeCredentialScope,
  readNativePermissionProofs,
  verifyHistoricalNativeResult,
} from '@/lib/engine-native/result'
import { readNativeArtifactDescriptors } from './native-artifact-custody'
import { verifyStoredNativeRunArtifacts } from './native-artifact-storage'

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
    include: { testRun: { select: { runId: true } } },
  })
  if (!row) return null
  if (row.status !== 'COMPLETED')
    return {
      id: row.id,
      testRunRunId: row.testRun?.runId ?? null,
      status: row.cancelledAt ? 'CANCELLED' : row.status,
      result: null,
      message: row.errorMessage ?? 'Native qualification has no completed receipt.',
    }
  try {
    const repository = new EngineNativeArtifactRepository(client)
    const engine = z.enum(['playwright', 'selenium']).parse(row.engine)
    const retained = await repository.readHistorical({ projectId, engine, artifactHash: row.artifactHash })
    const result = verifyNativeQualificationReceipt(row, retained)
    await verifyNativeQualificationPermissionLedger(client, row, retained)
    await verifyNativeQualificationCredentialLedger(client, row, retained)
    await verifyNativeQualificationArtifactLedger(client, row, retained, result)
    return { id: row.id, status: 'COMPLETED', result, message: null, testRunRunId: row.testRun?.runId ?? null }
  } catch {
    return {
      id: row.id,
      status: 'ERROR',
      testRunRunId: row.testRun?.runId ?? null,
      result: null,
      message: 'Retained native qualification evidence could not be verified.',
    }
  }
}

/** Exact proof verification independent of source activation or current project engine. */
export function verifyNativeQualificationReceipt(
  row: EngineNativeQualificationReceipt,
  retained: SealedNativeArtifact,
) {
  const engine = retained.artifact.engine
  if (
    row.engine !== engine ||
    row.status !== 'COMPLETED' ||
    row.targetProjectId !== retained.artifact.projectId ||
    row.artifactHash !== retained.artifactHash
  )
    throw Error('Native qualification receipt is not bound to this artifact.')
  if (
    isNativeCredentialScope(row.policyScope) &&
    (!row.credentialIssueHash ||
      row.credentialScopeVersion === null ||
      row.credentialMode !== 'brokered-http-loopback-v1')
  )
    throw Error('Native credential issue evidence is incomplete.')
  const closure = closureSchema.parse(JSON.parse(row.closureJson ?? 'null'))
  if (!row.reportText || !row.reportHash || !row.resultJson || !row.receiptHash || !row.completedAt)
    throw Error('Incomplete native qualification receipt.')
  if (row.policyScope === independentNativeTargetScope) {
    if (!row.targetReviewJson || !row.targetReviewHash || row.journeyExecutionCycleId || !row.testRunId)
      throw Error('Historical independent target review unavailable.')
    const reviewed = readIndependentNativeTargetReview(row.targetReviewJson, row.targetReviewHash)
    if (
      reviewed.projectId !== row.targetProjectId ||
      reviewed.environmentId !== row.environmentId ||
      reviewed.engine !== engine ||
      reviewed.artifactHash !== row.artifactHash ||
      new URL(reviewed.baseUrl).origin !== row.fixtureOrigin
    )
      throw Error('Historical independent target review changed.')
  } else if (row.targetReviewJson || row.targetReviewHash) throw Error('Unexpected native independent target review.')
  const sessionResources = readSessionManifest(retained.artifact.files)
  if (sessionResources) {
    if (
      row.policyScope !== independentNativeTargetScope ||
      !row.targetReviewJson ||
      !row.targetReviewHash ||
      row.sessionIdentityApprovalHash !==
        sessionIdentityApproval(
          {
            projectId: row.targetProjectId,
            artifactHash: row.artifactHash,
            baseUrl: readIndependentNativeTargetReview(row.targetReviewJson, row.targetReviewHash).baseUrl,
          },
          sessionResources,
        ).hash
    )
      throw Error('Historical native session identity approval changed.')
  } else if (row.sessionIdentityApprovalHash) throw Error('Unexpected native session identity approval.')
  const apiClients = readNativeApiClientManifest(retained.artifact.files)
  if (apiClients) {
    if (
      sessionResources ||
      row.policyScope !== independentNativeTargetScope ||
      !row.targetReviewJson ||
      !row.targetReviewHash ||
      row.apiClientIdentityApprovalHash !==
        apiClientIdentityApproval(
          {
            projectId: row.targetProjectId,
            artifactHash: row.artifactHash,
            baseUrl: readIndependentNativeTargetReview(row.targetReviewJson, row.targetReviewHash).baseUrl,
          },
          apiClients,
        ).hash
    )
      throw Error('Historical API client identity approval changed.')
  } else if (row.apiClientIdentityApprovalHash) throw Error('Unexpected API client identity approval.')
  if (
    isNativeHttpsPolicyScope(row.policyScope) !== !!row.tlsTrustHash ||
    (row.tlsTrustHash && !row.journeyExecutionCycleId)
  )
    throw Error('Native HTTPS trust receipt is missing or unexpected.')
  const hash =
    'sha256:' +
    createHash('sha256')
      .update(
        canonicalContractJson({
          id: row.id,
          ...(row.testRunId ? { testRunId: row.testRunId, caseTitle: row.caseTitle } : {}),
          ...(row.journeyExecutionCycleId ? { journeyExecutionCycleId: row.journeyExecutionCycleId } : {}),
          artifactHash: row.artifactHash,
          executableHash: retained.artifact.executableHash,
          engine,
          environmentId: row.environmentId,
          fixtureOrigin: row.fixtureOrigin,
          ...(row.policyScope ? { policyScope: row.policyScope } : {}),
          ...(row.targetReviewHash ? { targetReviewHash: row.targetReviewHash } : {}),
          ...(row.sessionIdentityApprovalHash ? { sessionIdentityApprovalHash: row.sessionIdentityApprovalHash } : {}),
          ...(row.apiClientIdentityApprovalHash
            ? { apiClientIdentityApprovalHash: row.apiClientIdentityApprovalHash }
            : {}),
          ...(row.tlsTrustHash ? { tlsTrustHash: row.tlsTrustHash } : {}),
          ...(row.artifactManifestHash ? { artifactManifestHash: row.artifactManifestHash } : {}),
          ...(row.credentialIssueHash
            ? {
                credentialIssueHash: row.credentialIssueHash,
                credentialScopeVersion: row.credentialScopeVersion,
                credentialMode: row.credentialMode,
              }
            : {}),
          exitCode: row.exitCode,
          reportHash: row.reportHash,
          closure,
        }),
      )
      .digest('hex')
  if (hash !== row.receiptHash) throw Error('Native qualification receipt changed.')
  const result = verifyHistoricalNativeResult(
    retained,
    {
      artifactHash: row.artifactHash,
      executableHash: retained.artifact.executableHash,
      engine,
      exitCode: row.exitCode,
      reportText: row.reportText,
      reportHash: row.reportHash,
      closure,
    },
    row.policyScope
      ? {
          scope: row.policyScope,
          ...(row.tlsTrustHash ? { tlsTrustHash: row.tlsTrustHash } : {}),
          requireNavigation: Boolean(row.journeyExecutionCycleId),
          ...(row.credentialMode ? { credentialEnvironmentId: row.environmentId } : {}),
        }
      : undefined,
  )
  if (canonicalContractJson(result) !== canonicalContractJson(JSON.parse(row.resultJson)))
    throw Error('Native qualification result changed.')

  return result
}

/** For native mutation mode, a historical passing or failed assertion must
 * still match the durable UI decisions and exact opaque wire-consumption IDs. */
export async function verifyNativeQualificationPermissionLedger(
  client: Pick<PrismaClient, 'engineNativeRunPermission'>,
  row: EngineNativeQualificationReceipt,
  retained: SealedNativeArtifact,
) {
  if (!isNativeJourneyPermissionScope(row.policyScope) && !isNativeCredentialLoginScope(row.policyScope)) return
  if (!row.reportText || (row.engine !== 'playwright' && row.engine !== 'selenium'))
    throw Error('Native permission evidence is incomplete.')
  const { assertNativePermissionConsumption } = await import('./native-run-permission-service')
  if (isNativeCredentialLoginScope(row.policyScope)) {
    if (row.policyScope !== nativeCredentialLoginScopeForEngine(row.engine))
      throw Error('Native credential login scope differs from engine.')
    const { proof, requestIds, consumedIds } = readNativeCredentialProof(
      retained,
      { engine: row.engine, reportText: row.reportText, exitCode: row.exitCode },
      row.environmentId,
      'login',
    )
    await assertNativePermissionConsumption(client, row, retained, proof.caseId, requestIds, consumedIds)
    return
  }
  const { proofs } = readNativePermissionProofs(
    retained,
    {
      engine: row.engine,
      reportText: row.reportText,
      exitCode: row.exitCode,
    },
    row.tlsTrustHash ?? undefined,
    isNativeDirectHttpsPolicyScope(row.policyScope),
    isNativeDirectSessionScope(row.policyScope),
  )
  for (const proof of proofs)
    await assertNativePermissionConsumption(client, row, retained, proof.caseId, proof.requestIds, proof.consumedIds)
}

export async function verifyNativeQualificationArtifactLedger(
  client: Pick<PrismaClient, 'engineNativeRunArtifact' | '$queryRaw'>,
  row: EngineNativeQualificationReceipt,
  retained: SealedNativeArtifact,
  result: ReturnType<typeof verifyNativeQualificationReceipt>,
) {
  if (!row.reportText || (row.engine !== 'playwright' && row.engine !== 'selenium'))
    throw Error('Native raw artifact evidence unavailable.')
  const descriptors = readNativeArtifactDescriptors(retained, {
    engine: row.engine,
    reportText: row.reportText,
    exitCode: row.exitCode,
  })
  return verifyStoredNativeRunArtifacts(client, row, retained, result, descriptors)
}

export async function verifyNativeQualificationCredentialLedger(
  client: Pick<PrismaClient, 'engineNativeCredentialIssue'>,
  row: EngineNativeQualificationReceipt,
  retained: SealedNativeArtifact,
) {
  if (!isNativeCredentialScope(row.policyScope)) return
  if (!row.reportText || (row.engine !== 'playwright' && row.engine !== 'selenium') || !row.credentialIssueHash)
    throw Error('Native credential issue evidence is incomplete.')
  if (
    row.policyScope !== nativeCredentialScope(row.engine) &&
    row.policyScope !== nativeCredentialLoginScopeForEngine(row.engine)
  )
    throw Error('Native credential scope differs from engine.')
  const { proof } = readNativeCredentialProof(
    retained,
    { engine: row.engine, reportText: row.reportText, exitCode: row.exitCode },
    row.environmentId,
    isNativeCredentialLoginScope(row.policyScope) ? 'login' : 'dom',
  )
  const { verifyNativeCredentialIssue } = await import('./native-credential-issue-service')
  const hash = await verifyNativeCredentialIssue(client, row, {
    version: 1,
    requestId: proof.requestId,
    caseId: proof.caseId,
    environmentId: proof.environmentId,
    origin: row.fixtureOrigin,
  })
  if (hash !== row.credentialIssueHash) throw Error('Native credential issue evidence changed.')
}
