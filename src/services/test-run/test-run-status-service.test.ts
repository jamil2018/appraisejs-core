import { beforeEach, expect, it, vi } from 'vitest'

const { findFirst, findMany } = vi.hoisted(() => ({ findFirst: vi.fn(), findMany: vi.fn() }))
vi.mock('./test-run-summary', () => ({
  withRunSummary: (run: object) => ({ runSummary: { target: 'test', attempt: null, neverStarted: false }, ...run }),
  runAttemptSelection: {},
  journeyRunBindingSelection: {},
}))
vi.mock('@/config/db-config', () => ({ default: { testRun: { findFirst, findMany } } }))
import { readTestRunStatus, readTestRunStatuses } from './test-run-status-service'

beforeEach(() => {
  findFirst.mockReset()
  findMany.mockReset()
})

it('scopes a slim status read to its project and omits report rows', async () => {
  findFirst.mockResolvedValue({
    id: 'run',
    runId: 'runtime',
    status: 'RUNNING',
    evidenceHealth: 'invalid_missing_report',
    result: 'PENDING',
    completedAt: null,
    testCases: [],
    reports: [{ id: 'report' }],
  })
  await expect(readTestRunStatus('run', 'project')).resolves.toMatchObject({
    id: 'run',
    reportAvailable: true,
    evidenceHealth: 'invalid_missing_report',
    runSummary: { target: 'test', neverStarted: false },
  })
  expect(findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: 'run', targetProjectId: 'project' },
      include: expect.objectContaining({ reports: { select: { id: true }, take: 1 } }),
    }),
  )
})

it('batches project-scoped status reads and rejects oversized requests', async () => {
  findMany.mockResolvedValue([])
  await expect(readTestRunStatuses(['one', 'two', 'one'], 'project')).resolves.toEqual([])
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: { in: ['one', 'two'] }, targetProjectId: 'project' } }),
  )
  await expect(
    readTestRunStatuses(
      Array.from({ length: 101 }, (_, i) => `${i}`),
      'project',
    ),
  ).rejects.toThrow('Invalid test run selection')
})

it('rejects missing identifiers before querying', async () => {
  await expect(readTestRunStatus(undefined as unknown as string, 'project')).rejects.toThrow(
    'Invalid test run selection',
  )
  await expect(readTestRunStatuses(undefined as unknown as string[], 'project')).rejects.toThrow(
    'Invalid test run selection',
  )
  expect(findFirst).not.toHaveBeenCalled()
  expect(findMany).not.toHaveBeenCalled()
})
