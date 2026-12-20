import { beforeEach, expect, it, vi } from 'vitest'
const fx = vi.hoisted(() => ({
  registered: vi.fn(),
  testRun: { findMany: vi.fn(), deleteMany: vi.fn() },
  testRunTestCase: { findMany: vi.fn() },
}))
vi.mock('@/lib/test-run/process-manager', () => ({ processManager: { has: fx.registered } }))
vi.mock('@/config/db-config', () => ({
  default: { ...fx, $transaction: async (fn: (tx: typeof fx) => unknown) => fn(fx) },
}))
vi.mock('@/lib/metrics/metric-calculator', () => ({
  recalculateMetricsForTestCases: vi.fn(),
  updateDashboardMetrics: vi.fn(),
}))
import { deleteTestRunsByIds } from './test-run-service'
const completed = { status: 'COMPLETED', intent: 'INDEPENDENT', testCases: [] }
beforeEach(() => {
  vi.resetAllMocks()
  fx.testRunTestCase.findMany.mockResolvedValue([])
})
it.each([
  { status: 'QUEUED' },
  { status: 'RUNNING' },
  { status: 'CANCELLING' },
  { runtimeCapsule: { id: 'capsule' } },
  { runtimeCapsuleExecutionAttempt: { id: 'attempt' } },
  { qualityJourneyExecutionBinding: { id: 'binding' } },
  { qualityJourneyExecutionEvidence: { id: 'receipt' } },
])('retains the full selection when a run is protected %o', async change => {
  fx.testRun.findMany.mockResolvedValue([completed, { ...completed, ...change }])
  await expect(deleteTestRunsByIds(['a', 'b'], 'project')).rejects.toMatchObject({ statusCode: 409 })
  expect(fx.testRun.deleteMany).not.toHaveBeenCalled()
})
it('refuses missing membership, then deletes only a scoped terminal run once', async () => {
  fx.testRun.findMany.mockResolvedValue([completed])
  await expect(deleteTestRunsByIds(['a', 'foreign'], 'project')).rejects.toMatchObject({ statusCode: 404 })
  expect(fx.testRun.deleteMany).not.toHaveBeenCalled()
  fx.testRun.deleteMany.mockResolvedValue({ count: 1 })
  await deleteTestRunsByIds(['a', 'a'], 'project')
  expect(fx.testRun.deleteMany).toHaveBeenCalledWith({ where: { targetProjectId: 'project', id: { in: ['a'] } } })
})

it('preserves a cancelled legacy run until its process is released', async () => {
  fx.testRun.findMany.mockResolvedValue([{ ...completed, status: 'CANCELLED', runId: 'owned' }])
  fx.registered.mockReturnValueOnce(true)
  await expect(deleteTestRunsByIds(['row'], 'project')).rejects.toMatchObject({ statusCode: 409 })
  expect(fx.registered).toHaveBeenCalledWith('owned')
  expect(fx.testRun.deleteMany).not.toHaveBeenCalled()
})
