import { expect, it, vi } from 'vitest'

import { checkTraceViewerStatusService } from './test-run-service'

const { getProcess } = vi.hoisted(() => ({ getProcess: vi.fn() }))

vi.mock('@/config/db-config', () => ({
  default: { testRun: { findUnique: async () => ({ testCases: [{ id: 'case-a' }, { id: 'case-b' }] }) } },
}))
vi.mock('@/lib/process/task-spawner', () => ({ taskSpawner: { getProcess } }))

it('tracks each trace viewer in the task spawner until its own process exits', async () => {
  const viewer = { isRunning: true }
  getProcess.mockImplementation((name: string) => (name === 'trace-viewer-case-a' ? viewer : undefined))
  const idle = { kind: 'ok', isRunning: false, processName: null }

  await expect(checkTraceViewerStatusService('run', 'case-a')).resolves.toEqual({
    kind: 'ok',
    isRunning: true,
    processName: 'trace-viewer-case-a',
  })
  await expect(checkTraceViewerStatusService('run', 'case-b')).resolves.toEqual(idle)
  viewer.isRunning = false
  await expect(checkTraceViewerStatusService('run', 'case-a')).resolves.toEqual(idle)
})
