import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { playwrightLifecycleSource } from './playwright-lifecycle'

const exec = promisify(execFile)
type Event = { type: 'launch' | 'closed'; id: string }

describe.skipIf(process.platform === 'win32')(
  'native Playwright worker lifecycle protocol (simulated browser only)',
  () => {
    it('waits for acknowledgement, observes successful close, and never acknowledges launch/close rejection or crash', async ctx => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-lifecycle-'))
      const socketPath = path.join(root, 'l.sock')
      const events: Event[] = []
      let badAck = false
      const server = net.createServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('data', chunk => {
          text += chunk
          if (!text.endsWith('\n')) return
          const event: Event = JSON.parse(text)
          events.push(event)
          socket.end(JSON.stringify({ type: 'ack', id: badAck ? 'incorrect' : event.id }) + '\n')
        })
      })
      try {
        try {
          await new Promise<void>((resolve, reject) => {
            server.once('error', reject)
            server.listen(socketPath, () => {
              server.off('error', reject)
              resolve()
            })
          })
        } catch (error) {
          if (
            !process.env.GITHUB_ACTIONS &&
            ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
          ) {
            ctx.skip('Local sandbox denies Unix sockets; hosted POSIX qualification required.')
            return
          }
          throw error
        }
        await writeFile(path.join(root, 'lifecycle.cjs'), playwrightLifecycleSource)
        // The driver below is a deterministic protocol double; no browser claim.
        await writeFile(
          path.join(root, 'worker.cjs'),
          `
const {withOwnedBrowser}=require('./lifecycle.cjs')
const mode=process.argv[2]
let connected=true
withOwnedBrowser(async()=>{
  console.log('launch invoked')
  if(mode==='launch-error') throw Error('launch failed')
  return {isConnected:()=>connected, close:async()=>{
    console.log('close invoked')
    if(mode==='close-error') throw Error('close failed')
    connected=false
  }}
}, async()=>{
  if(mode==='disconnected') connected=false
  if(mode==='use-error') throw Error('use failed')
}).catch(error=>{ console.error(error.message); process.exitCode=1 })
`,
        )
        const run = (mode: string, managed = true) =>
          exec(process.execPath, [path.join(root, 'worker.cjs'), mode], {
            cwd: root,
            env: { ...process.env, APPRAISE_NATIVE_LIFECYCLE_SOCKET: managed ? socketPath : '' },
          })
        const verifyPair = () => {
          expect(events.map(e => e.type)).toEqual(['launch', 'closed'])
          expect(events[0].id).toMatch(/^[0-9a-f-]{36}$/)
          expect(events[0].id).toBe(events[1].id)
        }
        await run('ok')
        verifyPair()
        const first = events[0].id
        events.length = 0
        await expect(run('use-error')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('use failed') })
        verifyPair()
        expect(events[0].id).not.toBe(first)
        for (const mode of ['launch-error', 'close-error', 'disconnected']) {
          events.length = 0
          await expect(run(mode)).rejects.toMatchObject({ code: 1 })
          expect(events.map(e => e.type)).toEqual(['launch'])
        }
        events.length = 0
        badAck = true
        await expect(run('ok')).rejects.toMatchObject({ code: 1, stdout: '' })
        expect(events.map(e => e.type)).toEqual(['launch'])
        events.length = 0
        await run('ok', false)
        expect(events).toEqual([])
      } finally {
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 30000)
  },
)

it('uses the identical lifecycle helper without a supervisor socket for portable execution', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-portable-'))
  try {
    await writeFile(path.join(root, 'lifecycle.cjs'), playwrightLifecycleSource)
    await writeFile(
      path.join(root, 'worker.cjs'),
      `
const {withOwnedBrowser}=require('./lifecycle.cjs')
let connected=true
withOwnedBrowser(async()=>{
  console.log('launch')
  return { isConnected:()=>connected, close:async()=>{connected=false;console.log('close')} }
},async()=>console.log('use')).catch(error=>{console.error(error);process.exitCode=1})
`,
    )
    const { stdout } = await exec(process.execPath, [path.join(root, 'worker.cjs')], {
      env: { ...process.env, APPRAISE_NATIVE_LIFECYCLE_SOCKET: '' },
    })
    expect(stdout.trim().split('\n')).toEqual(['launch', 'use', 'close'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
