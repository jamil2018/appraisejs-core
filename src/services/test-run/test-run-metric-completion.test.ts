import { expect, it, vi } from 'vitest'
import prisma from '@/config/db-config'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { reconcileCancelledCapsuleTestRun } from './runtime-capsule-stop-service'
import { scheduleTestRunCompletion } from './test-run-service'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(async () => undefined),
  commit: vi.fn(),
  readRun: vi.fn(),
  updateRun: vi.fn(async () => ({ count: 1 })),
}))
vi.mock('@/lib/metrics/metric-calculator', () => ({ updateMetricsForTestRun: mocks.refresh }))
vi.mock('@/services/test-run/run-evidence-summary-service', () => ({
  persistRunEvidenceHealth: async () => ({ evidenceHealth: 'valid' }),
}))
vi.mock('@/lib/test-run/winston-logger', () => ({ closeLogger: vi.fn(async () => undefined) }))
vi.mock('@/services/report/report-service', () => ({ storeReportFromFileService: async () => ({ success: true }) }))
vi.mock('@/config/db-config', () => ({
  default: {
    testRun: {
      update: vi.fn(),
      findUnique: async () => ({ status: 'RUNNING' }),
      findUniqueOrThrow: async () => ({ status: 'RUNNING', result: 'PENDING', reportPath: 'report.json' }),
    },
    testRunLog: { upsert: vi.fn() },
    $transaction: async (write: (tx: unknown) => Promise<unknown>) => {
      const result = await write({ testRun: { updateMany: mocks.updateRun, findUnique: mocks.readRun } })
      mocks.commit()
      return result
    },
  },
}))

it.each([0, 1])('refreshes recent metrics only after completion commits for exit %i', async exitCode => {
  vi.clearAllMocks()
  const onTerminal = vi.fn(async () => undefined)
  const process = { name: 'test-process', output: { stdout: [], stderr: [] }, startTime: new Date() }
  await scheduleTestRunCompletion({
    testRun: { id: 'case-run', runId: 'public-run' },
    environment: {} as never,
    logger: { info: vi.fn(), error: vi.fn() } as never,
    launch: vi.fn(async () => ({ process, reportPath: 'report.json' })) as never,
    waitForProcess: async () => exitCode,
    onTerminal,
  })
  await vi.waitFor(() => expect(onTerminal).toHaveBeenCalledOnce())
  expect(mocks.updateRun).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        status: 'COMPLETED',
        result: exitCode ? 'FAILED' : 'PASSED',
        completedAt: expect.any(Date),
      }),
    }),
  )
  expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith('case-run')
  expect(mocks.commit).toHaveBeenCalledBefore(mocks.refresh)
})

it('refreshes a cancelled capsule only on its owning committed transition', async () => {
  vi.clearAllMocks()
  const receipt = {
    schema: 'appraise.runtime-capsule-stop/local-v1',
    testRunId: 'case-run',
    runId: 'public-run',
    attemptId: 'attempt',
    kind: 'group_exit_observed',
    groupId: 34567,
    supervisorProtocol: 'appraise.owned-supervisor/v1',
    runtimeBrowserCleanup: 'CLOSE_ACKNOWLEDGED',
    observedAt: '2026-10-02T00:00:00.000Z',
  }
  const run = {
    id: receipt.testRunId,
    runId: receipt.runId,
    status: 'CANCELLING',
    result: 'PENDING',
    logPath: 'run.log',
    runtimeCapsuleExecutionAttempt: {
      id: receipt.attemptId,
      state: 'CANCELLED',
      outputCompletedAt: new Date(),
      stopReceiptJson: JSON.stringify(receipt),
      stopReceiptHash: hashRuntimeCapsuleValue(receipt),
    },
  }
  mocks.readRun.mockResolvedValue(run)
  await expect(reconcileCancelledCapsuleTestRun(new Proxy(prisma, {}), run.id)).resolves.toBe(true)
  expect(mocks.refresh).not.toHaveBeenCalled()
  mocks.updateRun.mockRejectedValueOnce(new Error('rollback'))
  await expect(reconcileCancelledCapsuleTestRun(prisma, run.id)).rejects.toThrow('rollback')
  expect(mocks.refresh).not.toHaveBeenCalled()
  mocks.commit.mockClear()
  await expect(reconcileCancelledCapsuleTestRun(prisma, run.id)).resolves.toBe(true)
  expect(mocks.commit).toHaveBeenCalledBefore(mocks.refresh)
  mocks.readRun.mockResolvedValue({ ...run, status: 'CANCELLED', result: 'CANCELLED' })
  await expect(reconcileCancelledCapsuleTestRun(prisma, run.id)).resolves.toBe(true)
  expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(run.id)
})
