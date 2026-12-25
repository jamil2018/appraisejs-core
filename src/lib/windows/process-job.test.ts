import { once } from 'node:events'
import { describe, expect, it } from 'vitest'

import { spawnInWindowsJob } from './process-job'

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
// Answers on fd 4 with its own PID and the PID of a descendant that ignores its parent's exit.
const target = (then: string) => `
const { spawn } = require('node:child_process'), fs = require('node:fs')
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true })
child.unref()
fs.writeSync(4, process.pid + ' ' + child.pid + '\\n')
${then}`

async function start(then: string) {
  const owned = spawnInWindowsJob(process.execPath, ['-e', target(then)])
  const [line] = await once(owned.child.stdio[4] as NodeJS.ReadableStream, 'data')
  return { ...owned, pids: String(line).trim().split(' ').map(Number) }
}

describe.skipIf(process.platform !== 'win32')('Windows process job', () => {
  it('stops the target and its detached descendants together', async () => {
    const { child, job, pids } = await start('setInterval(() => {}, 1000)')
    expect(pids.every(alive)).toBe(true)
    expect(await job.drained(50)).toBe(false)
    const exited = once(child, 'exit')
    job.terminate()
    await exited
    expect(await job.drained(2_000)).toBe(true)
    expect(pids.some(alive)).toBe(false)
    expect(() => job.terminate()).not.toThrow()
  })

  it('still owns a descendant after the target exits on its own', async () => {
    const { child, job, pids } = await start('process.exit(0)')
    if (child.exitCode === null) await once(child, 'exit')
    expect(alive(pids[1])).toBe(true)
    expect(await job.drained(50)).toBe(false)
    job.terminate()
    expect(await job.drained(2_000)).toBe(true)
    expect(alive(pids[1])).toBe(false)
  })
})
