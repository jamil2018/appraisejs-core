import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import net from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { parsePlaywrightNativeResult } from './playwright-result'
import { journeyOperation } from '@/lib/native-compiler/journey-steps'

const exec = promisify(execFile)

describe('engine-native Playwright source qualification', () => {
  it('discovers exact native test bytes in independent prepared and exported folders', async () => {
    const artifact = preparePlaywrightArtifact({
      cases: [
        {
          caseId: 'case-42',
          scenarioRevisionId: 'rev-1',
          title: 'Free shipping',
          steps: [
            {
              stepId: 'open-checkout',
              operationId: journeyOperation.goto,
              version: '1',
              inputs: { url: '/checkout' },
              action: { id: 'open', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
            },
            {
              stepId: 'check-shipping',
              operationId: journeyOperation.equals,
              version: '1',
              inputs: { elementName: '#shipping', elementText: 'Free', shouldEqual: true },
              action: { id: 'check', version: '1', definitionHash: 'sha256:' + 'b'.repeat(64) },
            },
          ],
        },
      ],
    })
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-playwright-artifact-'))
    const managed = path.join(root, 'managed')
    const exported = path.join(root, 'exported')
    const socketPath = path.join(root, 'lifecycle.sock')
    const lifecycleEvents: Array<{ type: 'launch' | 'closed'; id: string }> = []
    const lifecycle = net.createServer(socket => {
      let text = ''
      socket.setEncoding('utf8')
      socket.on('data', chunk => {
        text += chunk
        if (!text.endsWith('\n')) return
        const event = JSON.parse(text)
        lifecycleEvents.push(event)
        socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
      })
    })
    const server = createServer((req, res) => {
      if (req.url !== '/checkout') {
        res.writeHead(404).end()
        return
      }
      res.end(
        '<!doctype html><div id="shipping">' + (req.headers.host?.endsWith(':' + badPort) ? '$10' : 'Free') + '</div>',
      )
    })
    const badServer = createServer((_req, res) => res.end('<!doctype html><div id="shipping">$10</div>'))
    let badPort = 0
    try {
      for (const file of artifact.files) {
        for (const dir of [managed, exported]) await mkdir(path.dirname(path.join(dir, file.path)), { recursive: true })
        await writeFile(path.join(managed, file.path), file.source)
        await copyFile(path.join(managed, file.path), path.join(exported, file.path))
        expect(await readFile(path.join(exported, file.path), 'utf8')).toBe(file.source)
      }
      const cli = path.resolve('node_modules/@playwright/test/cli.js')
      const env = { ...process.env, NODE_PATH: path.resolve('node_modules') }
      for (const cwd of [managed, exported]) {
        const listed = await exec(process.execPath, [cli, 'test', '--list', '--reporter=list'], { cwd, env })
        expect(listed.stdout).toContain('case-42: Free shipping')
      }
      if (process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1') return
      await Promise.all([server, badServer].map(s => new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))))
      const correctAddress = server.address()
      const incorrectAddress = badServer.address()
      if (
        !correctAddress ||
        typeof correctAddress === 'string' ||
        !incorrectAddress ||
        typeof incorrectAddress === 'string'
      )
        throw Error('Fixture addresses absent.')
      badPort = incorrectAddress.port
      if (process.platform !== 'win32')
        await new Promise<void>((resolve, reject) => {
          lifecycle.once('error', reject)
          lifecycle.listen(socketPath, () => {
            lifecycle.off('error', reject)
            resolve()
          })
        })
      const expectedCases = [{ caseId: 'case-42', stepIds: ['open-checkout', 'check-shipping'] }]
      for (const cwd of [managed, exported]) {
        const lifecycleEnv = {
          ...env,
          APPRAISE_NATIVE_LIFECYCLE_SOCKET: process.platform !== 'win32' && cwd === managed ? socketPath : '',
        }
        const observedBefore = lifecycleEvents.length
        await exec(process.execPath, [cli, 'test'], {
          cwd,
          env: { ...lifecycleEnv, APPRAISE_BASE_URL: 'http://127.0.0.1:' + correctAddress.port },
        })
        const passing = parsePlaywrightNativeResult({
          reportText: await readFile(path.join(cwd, 'test-results/report.json'), 'utf8'),
          exitCode: 0,
          expectedCases,
        })
        expect(passing.cases[0].status).toBe('passed')
        expect(passing.cases[0].steps.map(s => s.status)).toEqual(['passed', 'passed'])
        await expect(
          exec(process.execPath, [cli, 'test'], {
            cwd,
            env: { ...lifecycleEnv, APPRAISE_BASE_URL: 'http://127.0.0.1:' + incorrectAddress.port },
          }),
        ).rejects.toMatchObject({ code: 1 })
        const report = JSON.parse(await readFile(path.join(cwd, 'test-results/report.json'), 'utf8'))
        expect(report.stats.unexpected).toBe(1)
        const failing = parsePlaywrightNativeResult({ reportText: JSON.stringify(report), exitCode: 1, expectedCases })
        expect(failing.cases[0].status).toBe('failed')
        expect(failing.cases[0].steps.map(s => s.status)).toEqual(['passed', 'failed'])
        expect(failing.cases[0].steps[1].error).toContain('$10')
        const observations = lifecycleEvents.slice(observedBefore)
        if (process.platform !== 'win32' && cwd === managed) {
          expect(observations.map(e => e.type)).toEqual(['launch', 'closed', 'launch', 'closed'])
          expect(observations[0].id).toBe(observations[1].id)
          expect(observations[2].id).toBe(observations[3].id)
          expect(observations[0].id).not.toBe(observations[2].id)
        } else expect(observations).toEqual([])
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      for (const s of [server, badServer])
        if (s.listening)
          await new Promise<void>(resolve => {
            s.closeAllConnections()
            s.close(() => resolve())
          })
      if (lifecycle.listening) await new Promise<void>(resolve => lifecycle.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  }, 180000)
})
