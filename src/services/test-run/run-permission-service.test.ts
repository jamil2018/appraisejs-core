import { randomUUID } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'

import { allowUnderFullAutonomy, answerRunPermission } from './run-permission-service'
import { readTestRunProgress } from './run-progress-service'

const { findRun, findProcess, findBinding, appendNote, nativePending, nativeAnswer } = vi.hoisted(() => ({
  findRun: vi.fn(),
  findProcess: vi.fn(),
  findBinding: vi.fn(),
  appendNote: vi.fn(),
  nativePending: vi.fn(),
  nativeAnswer: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({
  default: { testRun: { findFirst: findRun }, qualityJourneyExecutionTestRun: { findFirst: findBinding } },
}))
vi.mock('@/services/conversation/journey-conversation-thread-storage', () => ({ appendJourneyNote: appendNote }))
vi.mock('@/lib/test-run/process-manager', () => ({ processManager: { get: findProcess } }))
vi.mock('@/services/engine-native/native-run-permission-service', () => ({
  nativePermissionScope: 'http-loopback-per-request-v1',
  readNativePendingRunPermission: nativePending,
  answerNativeRunPermission: nativeAnswer,
}))

const testCase = {
  id: 'run-case',
  testCaseId: 'case',
  testSuiteId: 'suite',
  testCase: { title: 'Fill the cart' },
  reportTestCases: [],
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
  nativePending.mockReset()
  nativeAnswer.mockReset()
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

it('answers for the person only while the Journey has full autonomy, and notes each change it sends', async () => {
  const requestId = randomUUID()
  stdout.push(permission(requestId, 'WAITING'))
  const journey = { id: 'journey', targetProjectId: 'project' }
  for (const autonomy of ['ASK', 'BALANCED']) {
    findBinding.mockResolvedValueOnce({ executionCycle: { journey: { ...journey, autonomy } } })
    await allowUnderFullAutonomy('run')
  }
  // An independent run belongs to no Journey.
  findBinding.mockResolvedValueOnce(null)
  await allowUnderFullAutonomy('run')
  expect(write).not.toHaveBeenCalled()

  findBinding.mockResolvedValue({ executionCycle: { journey: { ...journey, autonomy: 'FULL' } } })
  await allowUnderFullAutonomy('run')
  await allowUnderFullAutonomy('run')
  expect(write.mock.calls).toEqual([[`appraise.permission.v1 ${requestId} ALLOWED\n`]])
  expect(appendNote).toHaveBeenCalledExactlyOnceWith(
    { journeyId: 'journey', targetProjectId: 'project' },
    expect.objectContaining({ content: expect.stringContaining('POST /api/items, after the test used “Add to cart”') }),
  )
})

it('native run permission routes only to its qualified live broker, never to a legacy process', async () => {
  const requestId = randomUUID()
  stdout.push(permission(requestId, 'WAITING'))
  findRun.mockResolvedValue({
    ...scope,
    id: 'stored',
    status: 'RUNNING',
    result: 'PENDING',
    testCases: [testCase],
    engineNativeQualification: { policyScope: 'http-loopback-get-head-v1' },
  })
  expect((await readTestRunProgress('run', 'project'))?.permission).toBeUndefined()
  await expect(answerRunPermission({ ...scope, requestId, answer: 'ALLOWED' })).rejects.toThrow(/qualified/)
  findRun.mockResolvedValue({
    ...scope,
    id: 'stored',
    status: 'RUNNING',
    result: 'PENDING',
    testCases: [testCase],
    engineNativeQualification: { policyScope: 'http-loopback-per-request-v1' },
  })
  nativePending.mockResolvedValue({
    state: 'WAITING',
    requestId,
    caseId: 'case',
    method: 'POST',
    url: 'http://127.0.0.1:43218/owned',
    body: '',
    control: 'Owned',
    hardToUndo: true,
    expiresAt: new Date(Date.now() + 1000).toISOString(),
  })
  expect((await readTestRunProgress('run', 'project'))?.permission).toMatchObject({ requestId, body: '' })
  await answerRunPermission({ ...scope, requestId, answer: 'REFUSED' })
  expect(nativeAnswer).toHaveBeenCalledWith(expect.anything(), { ...scope, requestId, answer: 'REFUSED' })
  expect(write).not.toHaveBeenCalled()
  findBinding.mockResolvedValue({
    executionCycle: { journey: { id: 'j', targetProjectId: 'project', autonomy: 'FULL' } },
    testRun: { engineNativeQualification: { id: 'native' } },
  })
  await allowUnderFullAutonomy('run')
  expect(nativeAnswer).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
})
