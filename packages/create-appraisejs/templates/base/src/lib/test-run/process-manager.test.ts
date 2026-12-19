import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SpawnedProcess } from '@/lib/process/task-spawner'
import { taskSpawner } from '@/lib/process/task-spawner'

import { processManager } from './process-manager'

function spawned(name: string): SpawnedProcess {
  return { name } as SpawnedProcess
}

describe('processManager cleanup', () => {
  afterEach(() => {
    processManager.clear()
    processManager.removeAllListeners()
  })

  it('replaces registrations without retaining the previous process listeners', () => {
    const scenario = vi.fn()
    processManager.on('scenario::end', scenario)
    processManager.register('run-1', spawned('old-process'))
    processManager.register('run-1', spawned('new-process'))

    taskSpawner.emit('stdout', {
      processName: 'old-process',
      data: '{"event":"scenario::end","data":{"scenarioName":"old"}}',
    })
    taskSpawner.emit('stdout', {
      processName: 'new-process',
      data: '{"event":"scenario::end","data":{"scenarioName":"new"}}',
    })

    expect(scenario).toHaveBeenCalledOnce()
    expect(scenario).toHaveBeenCalledWith(expect.objectContaining({ testRunId: 'run-1', scenarioName: 'new' }))
  })

  it('makes repeated cleanup a safe no-op', () => {
    processManager.register('run-1', spawned('process'))
    expect(processManager.unregister('run-1')).toBe(true)
    expect(processManager.unregister('run-1')).toBe(false)
  })

  it('emits only a structurally complete human-verification terminal event', () => {
    const blocked = vi.fn()
    processManager.on('test-run::blocked', blocked)
    processManager.register('run-1', spawned('process'))
    taskSpawner.emit('stdout', {
      processName: 'process',
      data: JSON.stringify({
        event: 'appraise.runtime.blocked/v1',
        data: {
          reason: 'human_verification_required',
          detectorVersion: 'captcha-structural/v1',
          provider: 'recaptcha',
          pageOrigin: 'https://example.test',
          frameOrigin: 'https://www.google.com',
          signatureId: 'iframe:recaptcha',
          checkpoint: 'before_operation',
          operation: 'browser.mouse.click@1',
          step: { id: 'step.click', version: '1' },
          observedAt: '2026-08-14T00:00:00.000Z',
        },
      }),
    })
    taskSpawner.emit('stdout', {
      processName: 'process',
      data: '{"event":"appraise.runtime.blocked/v1","data":{"reason":"text-only"}}',
    })
    expect(blocked).toHaveBeenCalledOnce()
    expect(blocked).toHaveBeenCalledWith(
      expect.objectContaining({ testRunId: 'run-1', reason: 'human_verification_required', provider: 'recaptcha' }),
    )
  })
})

it('releases retained output only after the matching process is terminal', async () => {
  const initial = taskSpawner.listenerCount('stdout')
  for (let i = 0; i < 5; i++) {
    const run = 'cleanup-' + i
    const task = await taskSpawner.spawn(process.execPath, ['-e', 'console.log("private-output".repeat(1024))'], {
      streamLogs: false,
      captureOutput: true,
      redactOutput: value => value.replaceAll('private', 'public'),
    })
    processManager.register(run, task)
    try {
      await taskSpawner.waitForProcess(task.name)
      expect(taskSpawner.getProcess(task.name)).toBe(task)
      expect(task.output.stdout.join('')).toContain('public-output')
      processManager.unregister(run)
      expect(taskSpawner.getProcess(task.name)).toBeUndefined()
      expect(task.output.stdout.join('')).toContain('public-output')
      expect(taskSpawner.listenerCount('stdout')).toBe(initial)
    } finally {
      processManager.unregister(run)
      taskSpawner.removeProcess(task.name)
    }
  }
})
