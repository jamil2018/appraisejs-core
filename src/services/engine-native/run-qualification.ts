import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { promisify } from 'node:util'
import path from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { launchMaterializedNativeQualification, NativeQualificationCancelled } from '@/lib/engine-native/launch'
import { readNativeQualificationResult } from '@/lib/engine-native/result'
import { persistNativeTestRunReport } from './native-test-run-report'
import { registerNativeFixtureRunControl, unregisterNativeFixtureRunControl } from './native-test-run-stop'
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
  createQualificationTestRun?: boolean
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
    let testRunId = input.qualificationTestRunId
    if (input.createQualificationTestRun) {
      if (testRunId) throw Error('Choose one native fixture TestRun admission path.')
      const created = await tx.testRun.create({
        data: {
          name: 'Native fixture: ' + plan.cases[0].title.slice(0, 90) + ' (' + input.requestId.slice(0, 8) + ')',
          targetProjectId: input.projectId,
          environmentId: env.id,
          testCases: { create: { testCaseId: input.caseId } },
        },
      })
      testRunId = created.id
    }
    if (testRunId) {
      const run = await tx.testRun.findFirst({
        where: {
          id: testRunId,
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
        testRunId,
        caseTitle: testRunId ? plan.cases[0].title : undefined,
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
  const requested = async () =>
    receipt.testRunId
      ? (
          await input.client.engineNativeQualificationReceipt.findUniqueOrThrow({
            where: { id: receipt.id },
            select: { cancellationRequestedAt: true },
          })
        ).cancellationRequestedAt !== null
      : false
  try {
    if (await requested()) throw new NativeQualificationCancelled(null)
    const scope = { repository, projectId: input.projectId, engine, artifactHash: input.artifactHash }
    const materialized = await materializeRetainedNativeArtifact({ ...scope, managedRoot: input.managedRoot })
    // Exact engine dependency installation, with package lifecycle scripts disabled.
    // No generation/transpilation and no need to install or invoke Cucumber.
    await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: materialized.root,
      timeout: 120000,
      maxBuffer: 1024 * 1024,
    })
    if (await requested()) throw new NativeQualificationCancelled(null)
    const launched = await launchMaterializedNativeQualification({
      ...scope,
      materialized,
      baseUrl,
      approvedFixtureOrigin: origin.origin,
      ...(receipt.testRunId
        ? {
            onControl: async control => {
              registerNativeFixtureRunControl(receipt.testRunId!, control)
              const observed = await input.client.engineNativeQualificationReceipt.updateMany({
                where: { id: receipt.id, status: 'RUNNING', ownedProcessGroupId: null },
                data: { ownedProcessGroupId: control.groupId },
              })
              if (observed.count !== 1) throw Error('Could not bind the owned native process.')
              if (await requested()) await control.requestCancellation()
            },
          }
        : {}),
    })
    if (await requested()) throw new NativeQualificationCancelled(launched.closure)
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
        where: { id: receipt.id, status: 'RUNNING', cancellationRequestedAt: null },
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
      if (changed.count !== 1) {
        const current = await tx.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: receipt.id } })
        if (current.cancellationRequestedAt) throw new NativeQualificationCancelled(launched.closure)
        throw Error('Native qualification receipt state changed.')
      }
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
    const testRun = receipt.testRunId
      ? await input.client.testRun.findUnique({ where: { id: receipt.testRunId }, select: { runId: true } })
      : null
    return { id: receipt.id, result, reportHash: launched.reportHash, testRunRunId: testRun?.runId ?? null }
  } catch (error) {
    const message = (error instanceof Error ? error.message : 'Native qualification infrastructure failed.').slice(
      0,
      2000,
    )
    await input.client.$transaction(async tx => {
      const current = await tx.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: receipt.id } })
      if (current.status !== 'RUNNING') return
      const cancelled =
        error instanceof NativeQualificationCancelled &&
        current.cancellationRequestedAt &&
        (error.closure !== null || current.ownedProcessGroupId === null)
      // Never claim a cancelled launched browser unless the supervisor acknowledged its drain and close.
      if (current.cancellationRequestedAt && !cancelled && current.ownedProcessGroupId !== null) {
        await tx.engineNativeQualificationReceipt.updateMany({
          where: { id: receipt.id, status: 'RUNNING' },
          data: { errorMessage: 'Native cancellation closure remains unverified.' },
        })
        return
      }
      const failed = await tx.engineNativeQualificationReceipt.updateMany({
        where: { id: receipt.id, status: 'RUNNING' },
        data: {
          status: 'ERROR',
          completedAt: new Date(),
          errorMessage: message,
          ...(cancelled
            ? { cancelledAt: new Date(), closureJson: error.closure ? JSON.stringify(error.closure) : undefined }
            : {}),
        },
      })
      if (failed.count === 1 && receipt.testRunId) {
        const terminal = await tx.testRun.updateMany({
          where: { id: receipt.testRunId, status: { in: ['RUNNING', 'CANCELLING'] } },
          data: {
            status: cancelled ? 'CANCELLED' : 'COMPLETED',
            result: cancelled ? 'CANCELLED' : 'BLOCKED',
            evidenceHealth: cancelled ? 'invalid_missing_report' : 'infrastructure_failure',
            completedAt: new Date(),
          },
        })
        if (terminal.count === 1)
          await tx.testRunTestCase.updateMany({
            where: { testRunId: receipt.testRunId, status: 'RUNNING' },
            data: { status: cancelled ? 'CANCELLED' : 'COMPLETED', result: 'UNTESTED' },
          })
      }
    })
    throw Error(message)
  } finally {
    if (receipt.testRunId) unregisterNativeFixtureRunControl(receipt.testRunId)
  }
}

export const defaultNativeQualificationRoot = () =>
  path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise', 'engine-native-qualification')
