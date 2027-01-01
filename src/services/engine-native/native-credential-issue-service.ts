import { createHash } from 'node:crypto'
import type { EngineNativeQualificationReceipt, Prisma, PrismaClient } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import {
  isNativeCredentialLoginActionSequence,
  nativeCredentialLoginMarker,
  nativeCredentialLoginScope,
} from '@/lib/engine-native/credential-login-scope'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { startNativeCredentialBroker, type NativeCredentialIssue } from './native-credential-broker'

export const nativeCredentialModes = {
  playwright: 'brokered-http-loopback-v1',
  selenium: 'brokered-http-loopback-v1',
} as const
export const nativeCredentialScopeForEngine = (engine: 'playwright' | 'selenium') =>
  engine === 'playwright' ? 'http-loopback-credential-broker-v1' : 'http-loopback-credential-dom-v1'
const unavailable = () => Error('Native credential is unavailable for the exact reviewed environment.')
export const privateCredentialReference = (reference: string | null | undefined) =>
  Boolean(
    reference &&
    /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(reference) &&
    !/^(?:PATH|HOME|TMPDIR|TMP|TEMP|PLAYWRIGHT_BROWSERS_PATH|CHROME_BIN|CHROMEDRIVER_PATH|NODE_OPTIONS|NODE_PATH|APPRAISE_BASE_URL|APPRAISE_ALLOW_CHANGES|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|DATABASE_URL)$/i.test(
      reference,
    ) &&
    !/^(?:APPRAISE_NATIVE_|APPRAISE_ENGINE_NATIVE_|APPRAISE_ENV_|NPM_CONFIG_|AWS_|OPENAI_|ANTHROPIC_|GITHUB_|CI_|LD_|DYLD_)/i.test(
      reference,
    ),
  )
const digest = (value: unknown) => 'sha256:' + createHash('sha256').update(canonicalContractJson(value)).digest('hex')

/** Scope validation never reads a password value. It is safe to perform repeatedly
 * and we use it before launch and again at the one-use issuance transaction. */
export async function currentCredentialScope(tx: Prisma.TransactionClient, receiptId: string) {
  const receipt = await tx.engineNativeQualificationReceipt.findUnique({
    where: { id: receiptId },
    include: { testRun: { include: { testCases: { select: { testCaseId: true } } } } },
  })
  if (
    !receipt ||
    !receipt.testRun ||
    !receipt.testRunId ||
    receipt.status !== 'RUNNING' ||
    receipt.testRun.status !== 'RUNNING' ||
    receipt.cancellationRequestedAt ||
    receipt.testRun.targetProjectId !== receipt.targetProjectId ||
    receipt.testRun.environmentId !== receipt.environmentId ||
    receipt.credentialMode !== 'brokered-http-loopback-v1' ||
    receipt.credentialScopeVersion === null ||
    (receipt.engine !== 'playwright' && receipt.engine !== 'selenium') ||
    (receipt.policyScope !== nativeCredentialScopeForEngine(receipt.engine) &&
      !(
        receipt.policyScope === nativeCredentialLoginScope &&
        receipt.engine === 'playwright' &&
        process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION === '1' &&
        receipt.testRun.intent === 'INDEPENDENT' &&
        !receipt.journeyExecutionCycleId
      )) ||
    receipt.testRun.testCases.length !== 1 ||
    receipt.testRun.testCases[0].testCaseId !== receipt.caseId
  )
    throw unavailable()
  const env = await tx.environment.findFirst({
    where: {
      id: receipt.environmentId,
      targetProjectId: receipt.targetProjectId,
      archivedAt: null,
      credentialState: 'REFERENCE_CONFIGURED',
      scopeVersion: receipt.credentialScopeVersion,
    },
    select: {
      id: true,
      baseUrl: true,
      scopeVersion: true,
      passwordEnvironmentVariable: true,
      username: true,
      discoveryAuthTransitPolicyJson: true,
    },
  })
  if (
    !env?.passwordEnvironmentVariable ||
    !privateCredentialReference(env.passwordEnvironmentVariable) ||
    env.discoveryAuthTransitPolicyJson
  )
    throw unavailable()
  const origin = new URL(env.baseUrl)
  if (
    origin.protocol !== 'http:' ||
    origin.hostname !== '127.0.0.1' ||
    origin.origin !== receipt.fixtureOrigin ||
    origin.username ||
    origin.password ||
    origin.hash ||
    origin.search
  )
    throw unavailable()
  const retained = await new EngineNativeArtifactRepository(tx).read({
    projectId: receipt.targetProjectId,
    engine: receipt.engine,
    artifactHash: receipt.artifactHash,
  })
  if (
    retained.artifact.cases.length !== 1 ||
    retained.artifact.cases[0].caseId !== receipt.caseId ||
    !retained.artifact.stepMappings.some(
      step => step.caseId === receipt.caseId && step.action.id === 'browser.forms.fill.configured.credential',
    ) ||
    retained.artifact.extensions?.length
  )
    throw unavailable()
  if (
    receipt.policyScope === nativeCredentialLoginScope &&
    (!isNativeCredentialLoginActionSequence(retained.artifact.stepMappings.map(s => s.action.id)) ||
      !retained.artifact.files.some(
        f => f.path === 'managed-policy.cjs' && f.source.includes(nativeCredentialLoginMarker),
      ))
  )
    throw unavailable()
  return { receipt, env, retained }
}
function opaqueIssue(receipt: EngineNativeQualificationReceipt, request: NativeCredentialIssue) {
  if (
    !receipt.testRunId ||
    receipt.credentialScopeVersion === null ||
    request.caseId !== receipt.caseId ||
    request.environmentId !== receipt.environmentId ||
    request.origin !== receipt.fixtureOrigin
  )
    throw unavailable()
  return {
    qualificationReceiptId: receipt.id,
    requestId: request.requestId,
    targetProjectId: receipt.targetProjectId,
    testRunId: receipt.testRunId,
    caseId: receipt.caseId,
    environmentId: receipt.environmentId,
    environmentScopeVersion: receipt.credentialScopeVersion,
    origin: receipt.fixtureOrigin,
    engine: receipt.engine,
    artifactHash: receipt.artifactHash,
  }
}

/** Called only after an owning native TestRun has been admitted. No password or
 * username is stored by this service; the already configured runtime reference
 * is resolved once privately inside the broker process. */
export async function startNativeRunCredentialSession(client: PrismaClient, receiptId: string) {
  const initial = await client.$transaction(tx => currentCredentialScope(tx, receiptId))
  const { receipt } = initial
  return startNativeCredentialBroker({
    caseId: receipt.caseId,
    environmentId: receipt.environmentId,
    origin: receipt.fixtureOrigin,
    resolve: async () => {
      const { env } = await client.$transaction(tx => currentCredentialScope(tx, receiptId))
      const reference = env.passwordEnvironmentVariable!
      if (reference !== initial.env.passwordEnvironmentVariable || env.username !== initial.env.username)
        throw unavailable()
      const password = process.env[reference]
      if (!password) throw unavailable()
      return { password, ...(env.username ? { username: env.username } : {}) }
    },
    onIssue: async request => {
      await client.$transaction(async tx => {
        const current = await currentCredentialScope(tx, receiptId)
        if (
          current.receipt.artifactHash !== receipt.artifactHash ||
          current.env.passwordEnvironmentVariable !== initial.env.passwordEnvironmentVariable ||
          current.env.username !== initial.env.username ||
          current.env.baseUrl !== initial.env.baseUrl
        )
          throw unavailable()
        const issue = opaqueIssue(current.receipt, request)
        await tx.engineNativeCredentialIssue.create({ data: { ...issue, issueHash: digest(issue) } })
      })
    },
  })
}

/** The root correlates the worker's value-free fill receipt with the durable issue.
 * Issuance alone never proves successful credential entry or authentication. */
export async function verifyNativeCredentialIssue(
  client: Pick<PrismaClient, 'engineNativeCredentialIssue'>,
  receipt: EngineNativeQualificationReceipt,
  request: NativeCredentialIssue,
) {
  const row = await client.engineNativeCredentialIssue.findUnique({ where: { qualificationReceiptId: receipt.id } })
  const expected = opaqueIssue(receipt, request)
  if (
    !row ||
    row.issueHash !== digest(expected) ||
    Object.entries(expected).some(([key, value]) => row[key as keyof typeof row] !== value)
  )
    throw unavailable()
  return row.issueHash
}
