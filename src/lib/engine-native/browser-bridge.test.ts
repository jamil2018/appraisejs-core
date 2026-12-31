import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { spawnOwnedProcessGroup, stopOwnedProcessGroup } from '@/lib/process/owned-process-stop'

const supervisorPath = path.resolve('scripts/owned-process-supervisor.mjs')
const bridge = path.resolve('scripts/engine-native-browser-bridge.mjs')
// These are protocol-only synthetic worker receipts, not browser-close proof.
const workerSource = `
const {createConnection}=require('node:net')
const {randomUUID}=require('node:crypto')
async function event(type,id){
  await new Promise((resolve,reject)=>{
    const socket=createConnection(process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET)
    let data=''
    socket.on('connect',()=>socket.write(JSON.stringify({type,id})+'\\n'))
    socket.on('data',chunk=>data+=chunk)
    socket.on('error',reject)
    socket.on('end',()=>{ const ack=JSON.parse(data); if(ack.type!=='ack'||ack.id!==id)reject(Error('wrong ack'));else resolve() })
  })
}
(async()=>{
  const one=randomUUID(),two=randomUUID()
  await event('launch',one); await event('launch',two)
  await event('closed',one)
  if(process.argv[1]==='complete')await event('closed',two)
})().catch(e=>{console.error(e);process.exitCode=2})
`
async function observe(mode: string) {
  const spawned = await spawnOwnedProcessGroup(process.execPath, [bridge, process.execPath, '-e', workerSource, mode], {
    supervisorPath,
    cwd: os.tmpdir(),
    env: { PATH: process.env.PATH ?? '' },
    requireRuntimeBrowserClose: true,
    streamLogs: false,
    captureOutput: true,
  })
  for (let i = 0; i < 300 && spawned.isRunning; i++) await delay(25)
  if (spawned.isRunning) {
    await stopOwnedProcessGroup(spawned).catch(() => {})
    throw Error('Bridge did not exit normally.')
  }
  return spawned
}
it.skipIf(process.platform === 'win32' || process.env.APPRAISE_NATIVE_MANAGED_PROOF !== '1')(
  'aggregates two acknowledged workers before outer group-exit proof',
  async () => {
    const spawned = await observe('complete')
    expect(spawned.exitCode, spawned.output.stderr.join('') + spawned.output.stdout.join('')).toBe(0)
    await expect(stopOwnedProcessGroup(spawned)).resolves.toMatchObject({
      kind: 'group_exit_observed',
      runtimeBrowserCleanup: 'CLOSE_ACKNOWLEDGED',
    })
  },
  15000,
)
it.skipIf(process.platform === 'win32' || process.env.APPRAISE_NATIVE_MANAGED_PROOF !== '1')(
  'does not certify incomplete browser teardown receipts',
  async () => {
    const spawned = await observe('incomplete')
    expect(spawned.exitCode, spawned.output.stderr.join('')).not.toBe(0)
    expect(spawned.output.stderr.join('')).toContain('incomplete')
    await expect(stopOwnedProcessGroup(spawned)).rejects.toMatchObject({ kind: 'exit_unverified' })
  },
  15000,
)
