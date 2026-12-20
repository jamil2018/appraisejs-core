import { beforeEach, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const m = vi.hoisted(() => ({
  project: vi.fn(),
  revalidate: vi.fn(),
  getRun: vi.fn(),
  createRun: vi.fn(),
  start: vi.fn(),
  traceStatus: vi.fn(),
  spawnTrace: vi.fn(),
  cancel: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: m.project }))
vi.mock('next/cache', () => ({ revalidatePath: m.revalidate }))
vi.mock('@/services/test-run/test-run-service', () => ({
  getTestRunByIdOrThrow: m.getRun,
  createTestRunFromValidatedValue: m.createRun,
  checkTraceViewerStatusService: m.traceStatus,
  spawnTraceViewerService: m.spawnTrace,
  cancelTestRunService: m.cancel,
}))
vi.mock('@/services/test-run/runtime-capsule-test-run-service', () => ({
  RuntimeCapsuleTestRunService: class {
    startIndependentAuthored = m.start
  },
}))
import {
  createTestRunAction,
  checkTraceViewerStatusAction,
  spawnTraceViewerAction,
  cancelTestRunAction,
} from './test-run/test-run-actions'

const value = {
  name: 'Synthetic run',
  environmentId: 'environment-a',
  tags: [],
  browserEngine: 'CHROMIUM' as const,
  testSuites: [],
}
beforeEach(() => {
  vi.resetAllMocks()
  m.project.mockResolvedValue({ id: 'project-a' })
  m.createRun.mockResolvedValue({ id: 'db-run-a', runId: 'run-a' })
  m.getRun.mockResolvedValue({ id: 'db-run-a', targetProjectId: 'project-a' })
  m.traceStatus.mockResolvedValue({ kind: 'available', isRunning: false, processName: 'synthetic' })
  m.spawnTrace.mockResolvedValue({ kind: 'no_trace_path' })
  m.cancel.mockResolvedValue({ kind: 'invalid_state', message: 'Run already finished' })
})

it('ACT-117 validates a scoped run before starting a synthetic runtime', async () => {
  expect(
    await createTestRunAction(null, value, undefined, { projectId: 'project-a', moduleId: 'module-a' }),
  ).toMatchObject({ status: 200, success: true })
  expect(m.createRun).toHaveBeenCalledWith(value, 'project-a', 'module-a')
  expect(m.start).toHaveBeenCalledWith({ testRunDbId: 'db-run-a' })
  m.createRun.mockClear()
  m.start.mockClear()
  expect((await createTestRunAction(null, { ...value, name: '' })).success).toBe(false)
  expect(m.createRun).not.toHaveBeenCalled()
  m.project.mockRejectedValueOnce(new ServiceError('stale', 'NOT_FOUND', 404))
  expect(await createTestRunAction(null, value)).toMatchObject({ status: 404, success: false })
  expect(m.createRun).not.toHaveBeenCalled()
  expect(m.start).not.toHaveBeenCalled()
})

it.each([
  ['ACT-118', () => checkTraceViewerStatusAction('run-a', 'case-a'), m.traceStatus],
  ['ACT-119', () => spawnTraceViewerAction('run-a', 'case-a'), m.spawnTrace],
  ['ACT-120', () => cancelTestRunAction('run-a'), m.cancel],
] as const)('%s checks scoped run before calling side-effecting service', async (_id, action, service) => {
  const result = await action()
  expect(result.success).toBe(_id === 'ACT-118')
  expect(m.getRun).toHaveBeenCalledWith('run-a', 'project-a')
  expect(service).toHaveBeenCalledOnce()
  service.mockClear()
  m.getRun.mockClear()
  m.revalidate.mockClear()
  m.getRun.mockRejectedValueOnce(new ServiceError('missing', 'NOT_FOUND', 404))
  expect(await action()).toMatchObject({ status: 404, success: false, error: 'missing' })
  expect(service).not.toHaveBeenCalled()
  expect(m.revalidate).not.toHaveBeenCalled()
})

it.each([0, -1, 1.5, 2, 65])('rejects unsupported worker count %s before reserving a run', async testWorkersCount => {
  expect(await createTestRunAction(null, { ...value, testWorkersCount })).toMatchObject({
    status: 400,
    success: false,
    error: 'This run requires one worker.',
  })
  expect(m.createRun).not.toHaveBeenCalled()
  expect(m.start).not.toHaveBeenCalled()
})
