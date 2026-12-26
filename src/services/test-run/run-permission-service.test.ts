import { randomUUID } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'

import { answerRunPermission } from './run-permission-service'
import { readTestRunProgress } from './run-progress-service'

const { findRun, findProcess } = vi.hoisted(() => ({ findRun: vi.fn(), findProcess: vi.fn() }))
vi.mock('@/config/db-config', () => ({ default: { testRun: { findFirst: findRun } } }))
vi.mock('@/lib/test-run/process-manager', () => ({ processManager: { get: findProcess } }))

const testCase = {
  id: 'run-case',
  testCaseId: 'case',
  testSuiteId: 'suite',
  testCase: { title: 'Fill the cart' },
  status: 'RUNNING',
  result: 'UNTESTED',
}
const scope = { runId: 'run', targetProjectId: 'project' }
const permission = (requestId: string, state: string) =>
  JSON.stringify({
    event: 'appraise.runtime.permission/v1',
    data: {
      requestId,
      state,
      caseId: 'case',
      ...(state === 'WAITING' && {
        control: 'Add to cart',
        hardToUndo: false,
        method: 'POST',
        url: 'https://shop.test/api/items',
        body: '{"product":"apricot"}',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    },
  })
let stdout: string[]
let write: ReturnType<typeof vi.fn>
beforeEach(() => {
  stdout = []
  write = vi.fn()
  findRun.mockResolvedValue({ ...scope, id: 'stored', status: 'RUNNING', result: 'PENDING', testCases: [testCase] })
  findProcess.mockReturnValue({ isRunning: true, output: { stdout }, process: { stdin: { writable: true, write } } })
})

it('shows the waiting request and gives the runner exactly one answer', async () => {
  const [old, requestId] = [randomUUID(), randomUUID()]
  stdout.push(permission(old, 'WAITING'), permission(old, 'REFUSED'), permission(requestId, 'WAITING'))
  expect(await readTestRunProgress('run', 'project')).toMatchObject({
    permission: { requestId, method: 'POST', url: 'https://shop.test/api/items', body: '{"product":"apricot"}' },
    permissionTest: 'Fill the cart',
  })
  await expect(answerRunPermission({ ...scope, requestId: old, answer: 'ALLOWED' })).rejects.toThrow(/no longer/)
  await answerRunPermission({ ...scope, requestId, answer: 'REFUSED' })
  await answerRunPermission({ ...scope, requestId, answer: 'REFUSED' })
  await expect(answerRunPermission({ ...scope, requestId, answer: 'ALLOWED' })).rejects.toThrow(/already answered/)
  expect(write.mock.calls).toEqual([[`appraise.permission.v1 ${requestId} REFUSED\n`]])
  expect((await readTestRunProgress('run', 'project'))?.permission).toBeUndefined()
})

it('does not answer for a run of another project or a run that stopped', async () => {
  const requestId = randomUUID()
  stdout.push(permission(requestId, 'WAITING'))
  findRun.mockResolvedValueOnce({ ...scope, status: 'CANCELLING' })
  await expect(answerRunPermission({ ...scope, requestId, answer: 'ALLOWED' })).rejects.toThrow(/no longer/)
  findRun.mockResolvedValueOnce(null)
  await expect(answerRunPermission({ ...scope, requestId, answer: 'ALLOWED' })).rejects.toThrow(/not found/)
  expect(write).not.toHaveBeenCalled()
})
