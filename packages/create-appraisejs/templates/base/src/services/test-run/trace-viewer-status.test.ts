import { afterEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ findUnique: vi.fn() }))
vi.mock('@/config/db-config', () => ({ default: { testRun: { findUnique: fixture.findUnique } } }))

import { taskSpawner } from '@/lib/process/task-spawner'
import { checkTraceViewerStatusService } from './test-run-service'

afterEach(() => vi.restoreAllMocks())

it('reads the shared viewer registry only after exact run and case membership', async () => {
  const processName = 'trace-viewer-case-one'
  const getProcess = vi.spyOn(taskSpawner, 'getProcess')
  fixture.findUnique.mockResolvedValueOnce(null)
  expect(await checkTraceViewerStatusService('run-one', 'case-one')).toEqual({ kind: 'test_run_not_found' })
  expect(getProcess).not.toHaveBeenCalled()

  fixture.findUnique.mockResolvedValueOnce({ testCases: [] })
  expect(await checkTraceViewerStatusService('run-one', 'case-one')).toEqual({ kind: 'test_case_not_in_run' })
  expect(getProcess).not.toHaveBeenCalled()

  fixture.findUnique.mockResolvedValue({ testCases: [{ id: 'case-one' }] })
  getProcess.mockReturnValueOnce({ isRunning: true } as ReturnType<typeof taskSpawner.getProcess>)
  expect(await checkTraceViewerStatusService('run-one', 'case-one')).toEqual({
    kind: 'ok',
    isRunning: true,
    processName,
  })
  expect(getProcess).toHaveBeenCalledWith(processName)

  getProcess.mockReturnValueOnce(undefined)
  expect(await checkTraceViewerStatusService('run-one', 'case-one')).toEqual({
    kind: 'ok',
    isRunning: false,
    processName: null,
  })
})
