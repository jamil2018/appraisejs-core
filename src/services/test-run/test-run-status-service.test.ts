import { beforeEach, expect, it, vi } from 'vitest'

const { findFirst, findMany } = vi.hoisted(() => ({ findFirst: vi.fn(), findMany: vi.fn() }))
vi.mock('@/config/db-config', () => ({ default: { testRun: { findFirst, findMany } } }))
import { readTestRunStatus, readTestRunStatuses } from './test-run-status-service'
import { nativeRunReceiptSelection, runAttemptSelection } from './test-run-summary'

beforeEach(() => {
  findFirst.mockReset()
  findMany.mockReset()
})

it('scopes a slim status read to its project and omits report rows', async () => {
  findFirst.mockResolvedValue({
    id: 'run',
    runId: 'runtime',
    status: 'RUNNING',
    intent: 'INDEPENDENT',
    environment: { name: 'Checkout' },
    runtimeCapsuleExecutionAttempt: null,
    engineNativeQualification: null,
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
    runSummary: { target: 'Environment record · Checkout', neverStarted: false },
  })
  expect(findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: 'run', targetProjectId: 'project' },
      include: expect.objectContaining({
        reports: { select: { id: true }, take: 1 },
        engineNativeQualification: nativeRunReceiptSelection,
        runtimeCapsuleExecutionAttempt: runAttemptSelection,
      }),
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

it('uses exact native attempt/source receipt for slim and batch status, not legacy fallback or raw receipt payload', async () => {
  const native = {
    id: 'native-receipt',
    engine: 'selenium',
    artifactHash: 'sha256:' + 'a'.repeat(64),
    fixtureOrigin: 'http://127.0.0.1:43217',
    status: 'RUNNING',
    startedAt: new Date(),
    completedAt: null,
    ownedProcessGroupId: 123,
    cancellationRequestedAt: new Date(),
    cancelledAt: null,
  }
  const row = {
    id: 'native-run',
    runId: 'native-public',
    status: 'CANCELLING',
    result: 'PENDING',
    completedAt: null,
    intent: 'INDEPENDENT',
    evidenceHealth: 'valid',
    environment: { name: 'Later mutable environment' },
    runtimeCapsuleExecutionAttempt: { id: 'legacy-attempt', state: 'FAILED' },
    engineNativeQualification: native,
    qualityJourneyExecutionBinding: null,
    testCases: [],
    reports: [],
  }
  findFirst.mockResolvedValue(row)
  const status = await readTestRunStatus(row.id, 'project')
  expect(status.runSummary).toEqual({
    target: 'Native selenium · http://127.0.0.1:43217',
    nativeSource: { engine: 'selenium', artifactHash: native.artifactHash },
    attempt: { id: 'native-receipt', state: 'CANCELLING' },
    neverStarted: false,
  })
  expect(status).not.toHaveProperty('engineNativeQualification')
  expect(status).not.toHaveProperty('runtimeCapsuleExecutionAttempt')
  expect(status.reportAvailable).toBe(false)
  findMany.mockResolvedValue([
    {
      ...row,
      status: 'COMPLETED',
      result: 'PASSED',
      engineNativeQualification: { ...native, status: 'COMPLETED', cancellationRequestedAt: null },
    },
  ])
  const batch = await readTestRunStatuses([row.id], 'project')
  expect(batch[0].runSummary).toMatchObject({
    nativeSource: { engine: 'selenium', artifactHash: native.artifactHash },
    attempt: { id: 'native-receipt', state: 'COMPLETED' },
  })
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      include: expect.objectContaining({ engineNativeQualification: nativeRunReceiptSelection }),
    }),
  )
})
