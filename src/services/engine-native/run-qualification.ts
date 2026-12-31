import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { promisify } from 'node:util'
import path from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { launchMaterializedNativeQualification } from '@/lib/engine-native/launch'
import { readNativeQualificationResult } from '@/lib/engine-native/result'
import { persistNativeTestRunReport } from './native-test-run-report'
import { readSavedNativeScenarioPlan } from './saved-scenario-source'
import { isIndependentNativePreview } from '@/services/coordinator/quality-journey-shared-resource-guard-service'

const exec = promisify(execFile)
/** Explicit in-app qualification of an exact artifact on an operator-configured,
 * anonymous owned fixture. Not a standard TestRun or Journey proof yet. */
export async function runSavedNativeQualification(input: {
  client: PrismaClient
  projectId: string
  caseId: string
  expectedUpdatedAt: Date
  artifactHash: string
  requestId: string
  managedRoot: string
  /** Internal fixture TestRun binding, not admitted from the ordinary UI until lifecycle parity. */
  qualificationTestRunId?: string
}) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1') throw Error('Native source review is not enabled.')
  const configured = process.env.APPRAISE_NATIVE_FIXTURE_ORIGIN
  if (!configured || process.platform === 'win32')
    throw Error('Configure the owned POSIX native qualification fixture first.')
  const origin = new URL(configured)
  const disallowed = new Set([process.env.PORT ?? '3000', process.env.APPRAISE_MCP_PORT ?? '3010'])
  if (
    origin.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(origin.hostname) ||
    origin.href !== origin.origin + '/' ||
    origin.username ||
    origin.password ||
    disallowed.has(origin.port)
  )
    throw Error('Native qualification requires an exact owned loopback origin, not AppraiseJS itself.')
  const repository = new EngineNativeArtifactRepository(input.client)
  const { receipt, engine, baseUrl } = await input.client.$transaction(async tx => {
    if (!(await isIndependentNativePreview(tx, input.projectId, input.caseId)))
      throw Error('Journey-owned scenarios require their approved Journey execution boundary.')
    const { engine, plan } = await readSavedNativeScenarioPlan(tx, input)
    if (plan.changesData)
      throw Error('The first native qualification preview only admits non-modifying independent tests.')
    const retained = await new EngineNativeArtifactRepository(tx).read({
      projectId: input.projectId,
      engine,
      artifactHash: input.artifactHash,
    })
    if (
      retained.artifact.cases.length !== 1 ||
      retained.artifact.cases[0].caseId !== input.caseId ||
      retained.artifact.cases[0].scenarioRevisionId !== plan.cases[0].scenarioRevisionId
    )
      throw Error('Prepared native source is stale. Review a new native revision first.')
    const eligible = await tx.environment.findMany({
      where: {
        targetProjectId: input.projectId,
        archivedAt: null,
        credentialState: 'NONE',
        username: null,
        passwordEnvironmentVariable: null,
      },
      select: { id: true, baseUrl: true },
      take: 100,
    })
    const matches = eligible.filter(env => {
      try {
        return new URL(env.baseUrl).origin === origin.origin
      } catch {
        return false
      }
    })
    if (matches.length !== 1)
      throw Error('Register exactly one anonymous environment at the configured native fixture origin.')
    const env = matches[0]!
    const prior = await tx.engineNativeQualificationReceipt.findUnique({
      where: { targetProjectId_requestId: { targetProjectId: input.projectId, requestId: input.requestId } },
    })
    if (prior) throw Error('This native qualification request was already submitted. It was not launched again.')
    if (input.qualificationTestRunId) {
      const run = await tx.testRun.findFirst({
        where: {
          id: input.qualificationTestRunId,
          targetProjectId: input.projectId,
          environmentId: env.id,
          intent: 'INDEPENDENT',
          status: 'QUEUED',
          result: 'PENDING',
          runtimeCapsule: null,
          runtimeCapsuleExecutionAttempt: null,
          engineNativeQualification: null,
        },
        include: { testCases: true, reports: { select: { id: true } } },
      })
      if (
        !run ||
        run.reports.length ||
        run.browserEngine !== 'CHROMIUM' ||
        run.testWorkersCount !== 1 ||
        run.testCases.length !== 1 ||
        run.testCases[0].testCaseId !== input.caseId ||
        run.testCases[0].status !== 'PENDING' ||
        run.testCases[0].result !== 'UNTESTED'
      )
        throw Error('Native fixture TestRun is not an exact unstarted independent selection.')
      const updated = await tx.testRun.updateMany({
        where: { id: run.id, status: 'QUEUED', result: 'PENDING' },
        data: { status: 'RUNNING' },
      })
      if (updated.count !== 1) throw Error('Native fixture TestRun is already reserved.')
      await tx.testRunTestCase.update({ where: { id: run.testCases[0].id }, data: { status: 'RUNNING' } })
    }
    const receipt = await tx.engineNativeQualificationReceipt.create({
      data: {
        targetProjectId: input.projectId,
        requestId: input.requestId,
        testRunId: input.qualificationTestRunId,
        caseTitle: input.qualificationTestRunId ? plan.cases[0].title : undefined,
        artifactHash: input.artifactHash,
        caseId: input.caseId,
        environmentId: env.id,
        fixtureOrigin: origin.origin,
        engine,
        status: 'RUNNING',
      },
    })
    return { receipt, engine, baseUrl: env.baseUrl }
  })
  try {
    const scope = { repository, projectId: input.projectId, engine, artifactHash: input.artifactHash }
    const materialized = await materializeRetainedNativeArtifact({ ...scope, managedRoot: input.managedRoot })
    // Exact engine dependency installation, with package lifecycle scripts disabled.
    // No generation/transpilation and no need to install or invoke Cucumber.
    await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: materialized.root,
      timeout: 120000,
      maxBuffer: 1024 * 1024,
    })
    const launched = await launchMaterializedNativeQualification({
      ...scope,
      materialized,
      baseUrl,
      approvedFixtureOrigin: origin.origin,
    })
    const result = await readNativeQualificationResult({ repository, projectId: input.projectId, result: launched })
    const receiptHash =
      'sha256:' +
      createHash('sha256')
        .update(
          canonicalContractJson({
            id: receipt.id,
            ...(receipt.testRunId ? { testRunId: receipt.testRunId, caseTitle: receipt.caseTitle } : {}),
            artifactHash: launched.artifactHash,
            executableHash: launched.executableHash,
            engine,
            environmentId: receipt.environmentId,
            fixtureOrigin: origin.origin,
            exitCode: launched.exitCode,
            reportHash: launched.reportHash,
            closure: launched.closure,
          }),
        )
        .digest('hex')
    const completedAt = new Date()
    await input.client.$transaction(async tx => {
      const changed = await tx.engineNativeQualificationReceipt.updateMany({
        where: { id: receipt.id, status: 'RUNNING' },
        data: {
          status: 'COMPLETED',
          completedAt,
          resultJson: JSON.stringify(result),
          reportText: launched.reportText,
          reportHash: launched.reportHash,
          closureJson: JSON.stringify(launched.closure),
          exitCode: launched.exitCode,
          receiptHash,
        },
      })
      if (changed.count !== 1) throw Error('Native qualification receipt state changed.')
      if (receipt.testRunId) {
        const retained = await new EngineNativeArtifactRepository(tx).read({
          projectId: input.projectId,
          engine,
          artifactHash: input.artifactHash,
        })
        await persistNativeTestRunReport(tx, {
          testRunId: receipt.testRunId,
          projectId: input.projectId,
          artifact: retained,
          result,
          completedAt,
        })
      }
    })
    return { id: receipt.id, result, reportHash: launched.reportHash }
  } catch (error) {
    const message = (error instanceof Error ? error.message : 'Native qualification infrastructure failed.').slice(
      0,
      2000,
    )
    await input.client.$transaction(async tx => {
      const failed = await tx.engineNativeQualificationReceipt.updateMany({
        where: { id: receipt.id, status: 'RUNNING' },
        data: { status: 'ERROR', completedAt: new Date(), errorMessage: message },
      })
      if (failed.count === 1 && receipt.testRunId) {
        const terminal = await tx.testRun.updateMany({
          where: { id: receipt.testRunId, status: 'RUNNING' },
          data: {
            status: 'COMPLETED',
            result: 'BLOCKED',
            evidenceHealth: 'infrastructure_failure',
            completedAt: new Date(),
          },
        })
        if (terminal.count === 1)
          await tx.testRunTestCase.updateMany({
            where: { testRunId: receipt.testRunId, status: 'RUNNING' },
            data: { status: 'COMPLETED', result: 'UNTESTED' },
          })
      }
    })
    throw Error(message)
  }
}

export const defaultNativeQualificationRoot = () =>
  path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise', 'engine-native-qualification')
