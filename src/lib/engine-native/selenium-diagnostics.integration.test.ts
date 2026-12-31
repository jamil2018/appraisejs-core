import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { diagnosticSeleniumOperations } from './selenium-diagnostics'
import { parseSeleniumNativeResult } from './selenium-result'

const exec = promisify(execFile)
const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const step = (operationId: string, inputs: Record<string, string | number | boolean> = {}) => ({
  operationId,
  inputs,
  version: '1' as const,
  action,
})
const go = (url: string) => step('browser.navigation.goto', { url })
const cookie = (name: string, expected: string) =>
  step('browser.browser.assertion.assert.browser.cookie', { name, expected })
const cases = [
  {
    caseId: 'geometry',
    steps: [
      go('/geometry'),
      step('browser.viewport.set', { width: 640, height: 480 }),
      step('browser.synchronization.wait.for.element.text', { elementName: '#viewport', expectedText: '640x480' }),
      step('browser.element.property.assertion.assert.element.bounding.box', {
        elementName: '#box',
        x: 20,
        y: 30,
        width: 100,
        height: 40,
      }),
    ],
  },
  { caseId: 'overflow', steps: [go('/overflow'), step('browser.assertions.no-horizontal-overflow')] },
  { caseId: 'accessible', steps: [go('/accessible'), step('browser.assertions.accessible', { target: '#labelled' })] },
  { caseId: 'persisted', steps: [go('/persisted'), step('browser.assertions.persisted', { target: '#persisted' })] },
  {
    caseId: 'cookies',
    steps: [
      go('/'),
      step('browser.browser.state.set.browser.cookie', { name: 'cross', value: 'one' }),
      cookie('cross', 'one'),
      go('/sub/page'),
      cookie('cross', 'one'),
      step('browser.browser.state.set.browser.cookie', { name: 'nested', value: 'two' }),
      cookie('nested', 'two'),
      go('/'),
      cookie('nested', ''),
      go('/sub/page'),
      cookie('nested', 'two'),
      step('browser.browser.state.clear.browser.cookies'),
      cookie('nested', ''),
      cookie('cross', ''),
      go('/'),
      cookie('cross', ''),
      go('/cookie-observation'),
      cookie('fixture', 'Correct'),
    ],
  },
  { caseId: 'console', steps: [go('/console'), step('browser.assertions.no-console-errors')] },
  { caseId: 'page-error', steps: [go('/page-error'), step('browser.assertions.no-console-errors')] },
  { caseId: 'http-error', steps: [go('/network'), step('browser.assertions.no-failed-network-requests')] },
  { caseId: 'transport-error', steps: [go('/transport'), step('browser.assertions.no-failed-network-requests')] },
].map(c => ({
  ...c,
  scenarioRevisionId: 'rev-' + c.caseId,
  title: c.caseId,
  steps: c.steps.map((s, i) => ({ ...s, stepId: c.caseId + '-' + i })),
}))
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)(
  'qualifies native viewport, cookie, DOM assertions and real scoped BiDi diagnostics against independent mutations',
  async () => {
    const exercised = new Set(cases.flatMap(c => c.steps.map(s => s.operationId)))
    expect(diagnosticSeleniumOperations.filter(op => !exercised.has(op[0])).map(op => op[0])).toEqual([])
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-diagnostics-'))
    let good = true
    let statusRequests = 0,
      transportRequests = 0
    const server = createServer((request, response) => {
      const url = request.url
      if (url === '/failure-status') {
        statusRequests++
        response.writeHead(good ? 200 : 500).end('status fixture')
        return
      }
      if (url === '/failure-transport') {
        transportRequests++
        if (good) response.end('transport fixture')
        else response.destroy()
        return
      }
      let content = ''
      if (url === '/geometry')
        content =
          '<style>body{margin:0}#box{position:absolute;left:20px;top:30px;width:' +
          (good ? '100' : '101') +
          'px;height:40px;background:blue}</style><div id="box"></div><div id="viewport"></div><script>const update=()=>document.getElementById("viewport").textContent=innerWidth+"x"+innerHeight;update();window.addEventListener("resize",update)</script>'
      else if (url === '/overflow')
        content = good ? '<div style="width:100px">Fits</div>' : '<div style="width:2000px">Overflows</div>'
      else if (url === '/accessible')
        content = good
          ? '<label id="name">Name</label><input id="labelled" aria-labelledby="name">'
          : '<input id="labelled">'
      else if (url === '/persisted') content = '<div id="persisted" ' + (good ? '' : 'hidden') + '>Saved</div>'
      else if (url === '/cookie-observation')
        response.setHeader('Set-Cookie', 'fixture=' + (good ? 'Correct' : 'Changed') + '; Path=/')
      else if (url === '/console' && !good) content = '<script>console.error("Owned synthetic console issue")</script>'
      else if (url === '/page-error' && !good)
        content = '<script>throw new Error("Owned synthetic uncaught exception")</script>'
      else if (url === '/network') content = '<script>fetch("/failure-status").catch(()=>{})</script>'
      else if (url === '/transport') content = '<script>fetch("/failure-transport").catch(()=>{})</script>'
      response.setHeader('Content-Type', 'text/html')
      response.end('<!doctype html><title>Diagnostic fixture</title>' + content)
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No owned fixture')
      const artifact = prepareSeleniumArtifact({ cases, changesData: true })
      const expectedCases = cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }))
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const target = path.join(cwd, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const run = () =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_ALLOW_CHANGES: 'true',
            },
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        const parse = (run: { code: number; stdout: string }) =>
          parseSeleniumNativeResult({ reportText: run.stdout, exitCode: run.code, expectedCases })
        good = true
        const passed = await run()
        expect(passed.code, passed.stdout + '\n' + passed.stderr).toBe(0)
        expect(parse(passed).cases.map(c => c.status)).toEqual(cases.map(() => 'passed'))
        good = false
        const failed = await run()
        expect(failed.code, failed.stdout + '\n' + failed.stderr).toBe(1)
        expect(parse(failed).cases.map(c => ({ status: c.status, last: c.steps.at(-1)?.status }))).toEqual(
          cases.map(() => ({ status: 'failed', last: 'failed' })),
        )
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
      expect(statusRequests).toBe(4)
      expect(transportRequests).toBeGreaterThanOrEqual(4)
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
