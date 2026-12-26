import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { describe, expect, it } from 'vitest'

import { createWindowsPrivateDirectory } from './private-storage'
import { spawnConfinedWindowsProcess, spawnInWindowsJob } from './process-job'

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

  it('confines a process to its own directory and stops it from starting programs', async () => {
    const id = randomUUID()
    const own = path.join(tmpdir(), `appraise-confined-${id}`)
    const outside = path.join(tmpdir(), `appraise-outside-${id}`)
    createWindowsPrivateDirectory(own, { writableAtLowIntegrity: true })
    createWindowsPrivateDirectory(outside)
    const script = `
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process')
const write = directory => { try { fs.writeFileSync(path.join(directory, 'file'), 'x'); return true } catch { return false } }
const started = !spawnSync(process.execPath, ['-e', '']).error
process.stdout.write(JSON.stringify([fs.readFileSync(0, 'utf8'), write(process.argv[1]), write(process.argv[2]), started]))`
    try {
      const { child, job } = spawnConfinedWindowsProcess(process.execPath, ['-e', script, own, outside], {
        cwd: own,
        env: process.env,
      })
      child.stdin.end('request')
      expect(JSON.parse(await text(child.stdout))).toEqual(['request', true, false, false])
      expect(await job.drained(2_000)).toBe(true)
    } finally {
      await rm(own, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })
})
