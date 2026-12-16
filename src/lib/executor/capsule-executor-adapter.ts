import { projectNativeReport } from '@/lib/runtime-capsule/native-report'
import { verifyNativeInstallation } from '@/lib/runtime-capsule/native-execution-receipt'
import { readVerifiedAttemptPreflight } from '@/lib/runtime-capsule/command-receipt-contract'
import { loadJourneyCapsuleSourceInTransaction, readFrozenNativePreflight } from '@/lib/runtime-capsule/journey-source'
import type { PrismaClient } from '@prisma/client'
import { waitForTask, type SpawnedProcess } from '@/lib/process/task-spawner'
import {
  ensureOwnedProcessGroupExited,
  spawnOwnedProcessGroup,
  stopOwnedProcessGroup,
} from '@/lib/process/owned-process-stop'
import { processManager } from '@/lib/test-run/process-manager'
import {
  hashCapsuleCommandReceipt,
  parseCanonicalCapsuleCommandReceipt,
  resolveSealedEnvironment,
  RuntimeCapsuleLeaseRepository,
  RuntimeCapsuleRepository,
  defaultCapsulePreflightDependencies,
  type CapsuleCommandReceiptV1,
} from '@/lib/runtime-capsule'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { credentialRedactor } from '@/lib/runtime-capsule/secret-redaction'

export type CapsuleExecutionRequest = {
  projectId: string
  validationHash: string
  testRunId: string
  runId: string
  capsuleRoot: string
  receiptHash: string
  attemptId?: string
  attemptOwnerToken?: string
  attemptVersion?: number
}

export class CapsuleExecutorAdapter {
  private readonly nativeCompletion = new Map<string, (code: number | null) => Promise<void>>()
  private readonly ownedProcesses = new Map<string, SpawnedProcess>()

  constructor(
    private readonly prisma: PrismaClient,
    private readonly appraiseRoot: string,
  ) {}

  async execute(input: CapsuleExecutionRequest): Promise<import('./types').TestRunExecutionResult> {
    const receipt = parseCanonicalCapsuleCommandReceipt(
      await fs.readFile(path.join(input.capsuleRoot, 'command-receipt.json'), 'utf8'),
    )
    this.assertReceipt(input, receipt)
    const leases = new RuntimeCapsuleLeaseRepository(this.prisma)
    const identity = { projectId: input.projectId, validationHash: input.validationHash, runId: input.runId }
    const lease = await leases.acquire(identity)
    let timer: ReturnType<typeof setInterval> | undefined
    const release = async () => {
      if (timer) clearInterval(timer)
      await leases.release({ ...identity, ownerToken: lease.ownerToken })
    }
    try {
      await leases.renew({ ...identity, ownerToken: lease.ownerToken })
      if (
        (await new RuntimeCapsuleRepository(this.prisma, this.appraiseRoot).inspect({
          ...identity,
          testRunId: input.testRunId,
        })) !== 'ready'
      )
        throw new Error('Capsule execution requires complete ready immutable storage.')
      await defaultCapsulePreflightDependencies.prepareOutput(input.capsuleRoot, receipt.outputs.report.path)
      await defaultCapsulePreflightDependencies.prepareOutput(input.capsuleRoot, receipt.outputs.log.path)
      await leases.renew({ ...identity, ownerToken: lease.ownerToken })
      const sealedEnvironment = resolveSealedEnvironment(receipt)
      const native = receipt.nativeExecution
      if (globalThis.process.platform === 'win32' && native)
        throw new Error('Native execution requires a supported POSIX host.')
      if (native) {
        if (!input.attemptId || !input.attemptOwnerToken)
          throw new Error('Native execution requires its reserved attempt and owner.')
        await verifyNativeInstallation(native)
      }
      if (input.attemptId) await this.assertExecutionAdmission(input, receipt)
      const redactReport = credentialRedactor([
        sealedEnvironment.APPRAISE_ENV_PASSWORD,
        sealedEnvironment.APPRAISE_ENV_USERNAME,
      ])
      const process = await spawnOwnedProcessGroup(receipt.command.executable, receipt.command.executionArgv, {
        // Capsule storage is data, not the installed application runtime.
        supervisorPath: path.join(globalThis.process.cwd(), 'scripts/owned-process-supervisor.mjs'),
        requireRuntimeBrowserClose: true,
        cwd: input.capsuleRoot,
        env: native
          ? {
              ...sealedEnvironment,
              CHROME_BIN: native.browser.path,
              ...(native.driver ? { CHROMEDRIVER_PATH: native.driver.path } : {}),
              ...(native.qaNoSandbox ? { APPRAISE_QA_NO_SANDBOX: '1' } : {}),
            }
          : sealedEnvironment,
        extendEnv: false,
        streamLogs: true,
        prefixLogs: true,
        logPrefix: `test-run-${input.runId}`,
        captureOutput: true,
        redactOutput: redactReport,
      })
      if (native)
        this.nativeCompletion.set(process.name, async exitCode => {
          const projected = projectNativeReport({
            stdout: process.output.stdout.join('\n'),
            exitCode,
            receipt: native,
            selection: receipt.selection,
            attemptId: input.attemptId!,
            receiptHash: input.receiptHash,
            runId: input.runId,
            testRunId: input.testRunId,
          })
          await fs.writeFile(path.join(input.capsuleRoot, receipt.outputs.report.path), JSON.stringify(projected), {
            mode: 0o600,
            flag: 'wx',
          })
          // The native runner has no Cucumber scenario event. Use the owned, validated
          // projection for its exact frozen case while this attempt can still collect output.
          const { caseId, suiteId } = receipt.selection.expectedCases[0]!
          const result = projected[0]!.appraiseNative.report.status
          if (result !== 'PASSED' && result !== 'FAILED') throw new Error('Native case result could not be verified.')
          await this.prisma.$transaction(async tx => {
            const changed = await tx.testRunTestCase.updateMany({
              where: {
                testRunId: input.testRunId,
                testCaseId: caseId,
                testSuiteId: suiteId,
                testRun: {
                  id: input.testRunId,
                  runId: input.runId,
                  targetProjectId: input.projectId,
                  intent: 'QUALITY_JOURNEY',
                  status: 'RUNNING',
                  runtimeCapsule: { validationHash: input.validationHash },
                  runtimeCapsuleExecutionAttempt: {
                    id: input.attemptId!,
                    ownerToken: input.attemptOwnerToken!,
                    receiptHash: input.receiptHash,
                    state: 'RUNNING',
                    outputCompletedAt: null,
                  },
                },
              },
              data: { status: 'COMPLETED', result },
            })
            if (changed.count !== 1) throw new Error('Native result could not be stored for its owned frozen case.')
          })
        })
      this.ownedProcesses.set(process.name, process)
      processManager.register(input.runId, process)
      timer = setInterval(() => {
        void leases.renew({ ...identity, ownerToken: lease.ownerToken }).catch(() => {
          void stopOwnedProcessGroup(process).catch(error =>
            console.error('[CapsuleExecutorAdapter] Owned process stop failed after lease loss:', error),
          )
        })
      }, 10_000)
      timer.unref?.()
      let finalizing: Promise<void> | undefined
      const finishExit = () => {
        finalizing ??= ensureOwnedProcessGroupExited(process)
          .then(release)
          .catch(error => console.error('[CapsuleExecutorAdapter] Owned group exit unverified:', error))
      }
      process.process.once('exit', finishExit)
      if (!process.isRunning) finishExit()
      return {
        process,
        ...(receipt.environment.entries.some(e => e.referenceKind === 'local-account') && { redactReport }),
        reportPath: path.join(input.capsuleRoot, receipt.outputs.report.path),
      }
    } catch (error) {
      await release()
      throw error
    }
  }

  private async assertExecutionAdmission(input: CapsuleExecutionRequest, receipt: CapsuleCommandReceiptV1) {
    await this.prisma.$transaction(async tx => {
      const frozenMode = await readFrozenNativePreflight(tx, input.testRunId)
      if (frozenMode !== receipt.nativeExecution?.nativePreflight)
        throw new Error('Capsule command differs from the frozen admission mode.')
      if (!frozenMode) return
      const source = await loadJourneyCapsuleSourceInTransaction(tx, input.testRunId)
      const attempt = await tx.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({
        where: { id: input.attemptId },
        include: { testRun: { select: { status: true, runId: true, targetProjectId: true } } },
      })
      const preflight = readVerifiedAttemptPreflight(attempt)
      if (
        source.identity.nativePreflight !== frozenMode ||
        source.identity.nativeTarget !== receipt.nativeExecution?.target ||
        attempt.testRunId !== input.testRunId ||
        attempt.testRun.runId !== input.runId ||
        attempt.testRun.targetProjectId !== input.projectId ||
        attempt.testRun.status !== 'RUNNING' ||
        attempt.state !== 'STARTING' ||
        attempt.ownerToken !== input.attemptOwnerToken ||
        attempt.version !== input.attemptVersion ||
        attempt.receiptHash !== input.receiptHash ||
        preflight?.status !== 'ready' ||
        preflight.receiptHash !== input.receiptHash ||
        preflight.nativePreflight !== frozenMode
      )
        throw new Error('A matching typed preflight result and owned attempt are required before launch.')
    })
  }

  waitForProcess(processName: string): Promise<number | null> {
    return this.waitForOwnedProcess(processName)
  }

  private async waitForOwnedProcess(processName: string): Promise<number | null> {
    const spawned = this.ownedProcesses.get(processName)
    if (!spawned) throw new Error('Capsule process-group ownership is unavailable for completion.')
    const exitCode = await waitForTask(processName)
    await ensureOwnedProcessGroupExited(spawned)
    await this.nativeCompletion.get(processName)?.(exitCode)
    return exitCode
  }

  releaseTerminalProcess(runId: string, processName: string): void {
    processManager.unregister(runId)
    this.ownedProcesses.delete(processName)
    this.nativeCompletion.delete(processName)
  }

  private assertReceipt(input: CapsuleExecutionRequest, receipt: CapsuleCommandReceiptV1) {
    if (
      hashCapsuleCommandReceipt(receipt) !== input.receiptHash ||
      receipt.ownership.targetProjectId !== input.projectId ||
      receipt.ownership.validationHash !== input.validationHash ||
      receipt.ownership.testRunId !== input.testRunId ||
      receipt.ownership.runId !== input.runId
    )
      throw new Error('Capsule execution receipt ownership or hash differs.')
  }
}
