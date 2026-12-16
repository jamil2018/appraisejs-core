import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownWindowsJob } from '../windows-capsule-job.mjs'

function kernel(counts, fail) {
  const calls = []
  const api = {
    CreateJobObjectW: (attributes, name) => {
      assert.equal(attributes, null)
      assert.equal(name, null)
      return 'job'
    },
    SetInformationJobObject: (handle, kind, info, size) => {
      assert.equal(handle, 'job')
      assert.equal(kind, 9)
      assert.equal(info.readUInt32LE(16), 0x2000)
      assert.equal(size, process.arch === 'ia32' ? 112 : 144)
      return 1
    },
    GetCurrentProcess: () => 'self',
    AssignProcessToJobObject: (handle, member) => {
      assert.equal(handle, 'job')
      assert.equal(member, 'self')
      return 1
    },
    QueryInformationJobObject: (handle, kind, state, size) => {
      assert.equal(handle, 'job')
      assert.equal(kind, 1)
      assert.equal(size, 48)
      state.writeUInt32LE(counts.shift(), 40)
      return 1
    },
  }
  return {
    calls,
    func(prototype) {
      const name = prototype.split('(')[0].split(' ').pop()
      return (...args) => {
        calls.push(name)
        return name === fail ? 0 : api[name](...args)
      }
    },
  }
}
test('requires the supervisor to be the sole job member before launch and after drain', () => {
  const drained = ownWindowsJob(kernel([1, 3, 2, 1, 0]))
  assert.equal(drained(), false)
  assert.equal(drained(), false)
  assert.equal(drained(), true)
  assert.throws(drained)
  assert.throws(() => ownWindowsJob(kernel([2])))
})
test('refuses launch if Windows cannot establish exclusive ownership', () => {
  for (const failed of [
    'CreateJobObjectW',
    'SetInformationJobObject',
    'AssignProcessToJobObject',
    'QueryInformationJobObject',
  ])
    assert.throws(() => ownWindowsJob(kernel([1], failed)))
})
