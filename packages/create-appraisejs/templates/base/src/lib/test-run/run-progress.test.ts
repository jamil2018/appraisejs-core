import { describe, expect, it } from 'vitest'

import { readLiveRunProgress, runProgressCaseKey } from './run-progress'

const step = (data: Record<string, unknown>) =>
  JSON.stringify({
    event: 'appraise.runtime.step/v1',
    data: {
      caseId: 'case-1',
      suiteId: 'suite-1',
      attemptId: 'attempt-1',
      title: 'Checkout',
      index: 0,
      total: 2,
      label: 'Open checkout',
      status: 'RUNNING',
      ...data,
    },
  })

describe('live test run progress', () => {
  it('keeps concurrent suite and case identities separate and replaces a finished step', () => {
    const observed = readLiveRunProgress([
      'ordinary output',
      step({}),
      step({ status: 'PASSED' }),
      step({ index: 1, label: 'Confirm order number' }),
      step({ suiteId: 'suite-2', title: 'Other checkout' }),
      step({ index: 2, label: 'Outside the declared step sequence' }),
    ])
    const first = observed.get(runProgressCaseKey('case-1', 'suite-1'))
    expect([...first!.steps.values()]).toEqual([
      { index: 0, label: 'Open checkout', state: 'PASSED' },
      { index: 1, label: 'Confirm order number', state: 'RUNNING' },
    ])
    expect(observed.get(runProgressCaseKey('case-1', 'suite-2'))?.title).toBe('Other checkout')
    expect(observed.get(runProgressCaseKey('case-1', null))).toBeUndefined()
  })

  it('uses the current execution attempt and ignores incomplete or unknown status records', () => {
    const observed = readLiveRunProgress([
      step({ index: 1, status: 'FAILED' }),
      '{"event":"appraise.runtime.step/v1","data":',
      step({ attemptId: 'attempt-2' }),
      step({ attemptId: 'attempt-2', status: 'INVENTED' }),
    ])
    const current = observed.get(runProgressCaseKey('case-1', 'suite-1'))
    expect(current?.attemptId).toBe('attempt-2')
    expect([...current!.steps.values()]).toEqual([{ index: 0, label: 'Open checkout', state: 'RUNNING' }])
  })
})

it('drops old observations after replacement, truncation and window eviction', () => {
  const lines = [step({})]
  const key = runProgressCaseKey('case-1', 'suite-1')
  expect(readLiveRunProgress(lines).get(key)?.attemptId).toBe('attempt-1')
  lines[0] = step({ attemptId: 'retry' })
  expect(readLiveRunProgress(lines).get(key)?.attemptId).toBe('retry')
  lines.push(...Array<string>(16384).fill('ordinary'))
  expect(readLiveRunProgress(lines).size).toBe(0)
  lines.length = 0
  expect(readLiveRunProgress(lines).size).toBe(0)
})
