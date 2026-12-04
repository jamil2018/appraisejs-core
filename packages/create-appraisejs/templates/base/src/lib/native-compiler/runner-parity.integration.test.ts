import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileNativePlan, nativeOperation } from './compiler'

const exec = promisify(execFile)
describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('standalone Chromium runner parity', () => {
  let forbiddenOrigin: string
  let forbiddenHits = 0
  const foreign = createServer((_req, res) => {
    forbiddenHits++
    res.end('Outside the reviewed origin')
  })
  const server = createServer((req, res) => {
    if (req.url === '/settling') {
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<!doctype html><title>Pending</title><script>setTimeout(() => document.title = "Ready", 400)</script>')
      return
    }
    if (req.url === '/start-receipt') {
      res.writeHead(302, { Location: '/api/Receipt?item=LOCAL-42&source=fixture#Details' }).end()
      return
    }
    if (req.url === '/api/Receipt?item=LOCAL-42&source=fixture') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ receipt: 'LOCAL-42' }))
      return
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: forbiddenOrigin + '/forbidden' }).end()
      return
    }
    if (req.url === '/image') {
      res.writeHead(302, { Location: forbiddenOrigin + '/pixel' }).end()
      return
    }
    if (req.url !== '/checkout') {
      res.writeHead(404).end()
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<!doctype html><title>Order confirmed</title><script>setTimeout(()=>{const p=document.createElement("p");p.id="receipt";p.textContent="Order 42";document.body.appendChild(p)},175)</script><body><img src="/image"></body>',
      )
  })
  let directory: string
  let baseUrl: string
  beforeAll(async () => {
    await new Promise<void>(resolve => foreign.listen(0, '127.0.0.1', resolve))
    const addrForeign = foreign.address()
    if (!addrForeign || typeof addrForeign === 'string') throw new Error('Missing second loopback fixture')
    forbiddenOrigin = `http://127.0.0.1:${addrForeign.port}`
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-native-parity-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Missing loopback port')
    baseUrl = `http://127.0.0.1:${addr.port}/checkout`
  })
  afterAll(async () => {
    foreign.closeAllConnections()
    await new Promise<void>(resolve => foreign.close(() => resolve()))
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })

  async function runEmitted(emitted: ReturnType<typeof compileNativePlan>) {
    const file = path.join(directory, emitted.filename)
    await writeFile(file, emitted.source)
    return exec(process.execPath, [file], {
      timeout: 40000,
      env: {
        ...process.env,
        NODE_PATH: [path.join(process.cwd(), 'node_modules'), process.env.NODE_PATH]
          .filter(Boolean)
          .join(path.delimiter),
      },
    }).then(
      ({ stdout }) => ({ code: 0, stdout }),
      error => ({ code: error.code, stdout: error.stdout }),
    )
  }

  const fixedWaits = [
    { stepId: 'milliseconds', operationId: nativeOperation.waitMilliseconds, version: '1', inputs: { timeout: 800 } },
    { stepId: 'seconds', operationId: nativeOperation.waitSeconds, version: '1', inputs: { duration: 0.8 } },
  ] as const

  it('waits for the delayed title with each canonical wait handler', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      const url = new URL('/settling', baseUrl).href
      for (const { operationId, inputs } of fixedWaits) {
        await page.goto(url)
        await executeBrowserOperation(operationId + '@1', {
          world: { page },
          inputs,
          baseUrl: url,
          resolveLocator: () => {
            throw Error('Fixed waits do not use locators')
          },
        })
        expect(await page.title()).toBe('Ready')
      }
    } finally {
      await browser.close()
    }
  }, 30000)

  it.each(['playwright', 'selenium'] as const)(
    'waits for the delayed title with both units through %s',
    async target => {
      const emitted = compileNativePlan(
        {
          version: 1,
          baseUrl: new URL('/settling', baseUrl).href,
          steps: [
            { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
            fixedWaits[0],
            { stepId: 'first-title', operationId: nativeOperation.title, version: '1', inputs: { expected: 'Ready' } },
            { stepId: 'reload', operationId: nativeOperation.reload, version: '1', inputs: {} },
            fixedWaits[1],
            { stepId: 'second-title', operationId: nativeOperation.title, version: '1', inputs: { expected: 'Ready' } },
          ],
        },
        target,
      )
      const waitCall = target === 'playwright' ? 'page.waitForTimeout(800)' : 'driver.sleep(800)'
      expect(emitted.source.split(waitCall)).toHaveLength(3)
      const result = await runEmitted(emitted)
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout).steps.map((step: { status: string }) => step.status)).toEqual(
        Array(6).fill('PASSED'),
      )
    },
    45000,
  )

  it.each(['playwright', 'selenium'] as const)(
    'runs the reviewed plan and its edited assertion through %s',
    async target => {
      for (const expected of ['Order confirmed', 'Review-required title']) {
        const emitted = compileNativePlan(
          {
            version: 1,
            baseUrl,
            steps: [
              { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
              { stepId: 'reload', operationId: nativeOperation.reload, version: '1', inputs: {} },
              {
                stepId: 'receipt',
                operationId: nativeOperation.text,
                version: '1',
                inputs: { target: '#receipt', text: 'Order 42' },
              },
              { stepId: 'title', operationId: nativeOperation.title, version: '1', inputs: { expected } },
              {
                stepId: 'after',
                operationId: nativeOperation.title,
                version: '1',
                inputs: { expected: 'Order confirmed' },
              },
            ],
          },
          target,
        )
        const result = await runEmitted(emitted)
        const passing = expected === 'Order confirmed'
        expect(result.code, result.stdout).toBe(passing ? 0 : 1)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({
          target,
          planHash: emitted.planHash,
          status: passing ? 'PASSED' : 'FAILED',
          steps: [
            { stepId: 'open', status: 'PASSED' },
            { stepId: 'reload', status: 'PASSED' },
            { stepId: 'receipt', status: 'PASSED' },
            { stepId: 'title', status: passing ? 'PASSED' : 'FAILED', expected, observed: 'Order confirmed' },
            { stepId: 'after', status: passing ? 'PASSED' : 'SKIPPED' },
          ],
        })
      }
    },
    90000,
  )
  function urlCases() {
    const finalUrl = new URL('/api/Receipt?item=LOCAL-42&source=fixture#Details', baseUrl).href
    return [
      { id: 'full-match', operationId: nativeOperation.fullUrl, expected: finalUrl, passes: true },
      {
        id: 'contains-match',
        operationId: nativeOperation.urlContains,
        expected: 'Receipt?item=LOCAL-42',
        passes: true,
      },
      {
        id: 'full-mismatch',
        operationId: nativeOperation.fullUrl,
        expected: finalUrl.replace('#Details', ''),
        passes: false,
      },
      {
        id: 'contains-mismatch',
        operationId: nativeOperation.urlContains,
        expected: 'receipt?item=LOCAL-42',
        passes: false,
      },
    ]
  }

  it('checks the reference URL behavior using the legacy browser handlers against the loopback receipt', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      const url = new URL('/start-receipt', baseUrl).href
      await page.goto(url)
      for (const { operationId, expected, passes } of urlCases()) {
        const operation = executeBrowserOperation(operationId + '@1', {
          world: { page },
          inputs: { expected },
          baseUrl: url,
          resolveLocator: () => {
            throw Error('URL assertions do not use locators')
          },
        })
        if (passes) await operation
        else await expect(operation).rejects.toMatchObject({ code: 'operation_assertion_failed' })
      }
    } finally {
      await browser.close()
    }
  }, 30000)

  it.each(['playwright', 'selenium'] as const)(
    'checks final URL equality and case-sensitive containment through %s',
    async target => {
      const cases = urlCases()
      // Stop at the first failed assertion; keep the remaining approved step in the report.
      for (const failure of [undefined, cases[2], cases[3]]) {
        const checks = failure ? [failure, cases[0]!] : cases.slice(0, 2)
        const emitted = compileNativePlan(
          {
            version: 1,
            baseUrl: new URL('/start-receipt', baseUrl).href,
            steps: [
              { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
              ...checks.map(check => ({
                stepId: check.id,
                operationId: check.operationId,
                version: '1',
                inputs: { expected: check.expected },
              })),
            ],
          },
          target,
        )
        const result = await runEmitted(emitted)
        expect(result.code, result.stdout).toBe(failure ? 1 : 0)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({
          target,
          planHash: emitted.planHash,
          status: failure ? 'FAILED' : 'PASSED',
          steps: [
            { stepId: 'open', status: 'PASSED' },
            ...checks.map((check, index) =>
              failure && index > 0
                ? { stepId: check.id, status: 'SKIPPED' }
                : {
                    stepId: check.id,
                    status: check.passes ? 'PASSED' : 'FAILED',
                    expected: check.expected,
                    observed: check.passes
                      ? 'The current URL matched the approved expectation.'
                      : 'The current URL did not match the approved expectation.',
                  },
            ),
          ],
        })
        if (failure) expect(result.stdout).not.toContain('#Details')
      }
    },
    90000,
  )

  it.each(['playwright', 'selenium'] as const)(
    'confines %s redirects and subresources to the reviewed origin',
    async target => {
      const emitted = compileNativePlan(
        {
          version: 1,
          baseUrl: new URL('/redirect', baseUrl).href,
          steps: [{ stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }],
        },
        target,
      )
      const result = await runEmitted(emitted)
      expect(result.code, result.stdout).toBe(2)
      expect(JSON.parse(result.stdout)).toMatchObject({ status: 'ERROR', steps: [{ stepId: 'open', status: 'ERROR' }] })
      expect(forbiddenHits).toBe(0)
    },
    45000,
  )
})
