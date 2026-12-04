import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { assessNativeJourneyCompatibility } from '@/lib/runtime-capsule/journey-native-plan'
import { compileNativePlan, nativeOperation } from './compiler'

const exec = promisify(execFile)
const pathnameOperation = 'browser.navigation.assertion.assert.url.route.equals'
const redirect = '/Receipt/order%2F42?code=Pre%2BSeed#Part%2FOne'
const navigate = { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }
function urlChecks(origin: string) {
  return [
    { id: 'full', operationId: nativeOperation.fullUrl, expected: origin + redirect, pass: true },
    {
      id: 'across-query-and-fragment',
      operationId: nativeOperation.urlContains,
      expected: '%2F42?code=Pre%2BSeed#Part%2FOne',
      pass: true,
    },
    {
      id: 'different-escape-case',
      operationId: nativeOperation.fullUrl,
      expected: origin + redirect.replace('order%2F', 'order%2f'),
      pass: false,
    },
    {
      id: 'case-insensitive-path-would-match',
      operationId: nativeOperation.urlContains,
      expected: '/receipt/order',
      pass: false,
    },
    {
      id: 'decoded-query-would-match',
      operationId: nativeOperation.urlContains,
      expected: 'code=Pre+Seed',
      pass: false,
    },
    { id: 'encoded-fragment-case', operationId: nativeOperation.urlContains, expected: '#Part%2fOne', pass: false },
  ]
}
const urlStep = (check: ReturnType<typeof urlChecks>[number]) => ({
  stepId: check.id,
  operationId: check.operationId,
  version: '1',
  inputs: { expected: check.expected },
})

it('refuses the pathname operation at managed eligibility and at both standalone compilers', () => {
  const route = { stepId: 'pathname', operationId: pathnameOperation, version: '1', inputs: { route: '/receipt' } }
  const source = [navigate, route].map(({ stepId, operationId, inputs }) => ({
    stepId,
    definition: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    operation: {
      id: operationId,
      version: '1',
      handler: defaultOperationDefinitions.find(op => op.id === operationId)!.handler,
    },
    parameters: Object.entries(inputs).map(([name, value]) => ({ name, type: 'string', value })),
    locatorRequirements: [],
    testData: [],
  }))
  const eligibility = assessNativeJourneyCompatibility(
    JSON.stringify({
      kind: 'PREPARED_RUNTIME_CAPSULE',
      sourceScenarioRevisionId: 'receipt',
      sourceScenarioContentHash: 'sha256:' + 'b'.repeat(64),
      steps: source,
    }),
  )
  expect(eligibility).toMatchObject({
    eligible: false,
    stepId: route.stepId,
    operationId: pathnameOperation,
    reason: 'This operation has not qualified for managed native execution.',
  })
  for (const target of ['playwright', 'selenium'] as const) {
    expect(() =>
      compileNativePlan({ version: 1, baseUrl: 'http://127.0.0.1:1234/checkout', steps: [navigate, route] }, target),
    ).toThrow('Unsupported native operation ' + pathnameOperation + '@1')
  }
})

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('GET-only loopback receipt URL semantics', () => {
  let directory: string, origin: string
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.method || '')
    if (req.method !== 'GET') return void res.writeHead(405, { Allow: 'GET' }).end()
    if (req.url === '/checkout') return void res.writeHead(302, { Location: redirect }).end()
    if (req.url === redirect.split('#')[0] || req.url === '/waiting')
      return void res
        .writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
        .end('<title>Preseeded receipt</title><main>Order 42</main>')
    res.writeHead(404).end()
  })
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-receipt-url-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing loopback fixture')
    origin = 'http://127.0.0.1:' + address.port
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
    expect(new Set(requests)).toEqual(new Set(['GET']))
  })
  const canonical = (page: Page, operationId: string, inputs: Record<string, string>) =>
    executeBrowserOperation(operationId + '@1', {
      world: { page },
      baseUrl: origin + '/checkout',
      inputs,
      resolveLocator: () => {
        throw Error('URL operations do not use locators')
      },
    })
  async function withPage(check: (page: Page) => Promise<void>) {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      await check(await browser.newPage())
    } finally {
      await browser.close()
    }
  }
  it('checks the canonical full URL and substring against the serialized redirect destination', async () =>
    withPage(async page => {
      await canonical(page, nativeOperation.navigate, {})
      expect(page.url()).toBe(origin + redirect)
      for (const c of urlChecks(origin)) {
        const predicate = canonical(page, c.operationId, { expected: c.expected })
        if (c.pass) await expect(predicate, c.id).resolves.toBeUndefined()
        else await expect(predicate, c.id).rejects.toMatchObject({ code: 'operation_assertion_failed' })
      }
    }))
  it(
    'waits for the lowercased expected pathname and checks it again after settling',
    async () =>
      withPage(async page => {
        await canonical(page, nativeOperation.navigate, {})
        page.setDefaultNavigationTimeout(450)
        // An identical mixed-case pathname fails because only the approved input is lowercased.
        await expect(canonical(page, pathnameOperation, { route: '/Receipt/order%2F42' })).rejects.toMatchObject({
          code: 'operation_assertion_failed',
        })
        await page.goto(origin + '/waiting')
        page.setDefaultNavigationTimeout(4000)
        let inspectedInitial!: () => void
        const sawInitial = new Promise<void>(resolve => {
          inspectedInitial = resolve
        })
        const realWait = page.waitForURL.bind(page)
        // Observe the canonical handler's first predicate evaluation; let the real Playwright wait handle every navigation.
        const observedWait = vi.spyOn(page, 'waitForURL').mockImplementation((matcher, options) => {
          if (typeof matcher !== 'function') return realWait(matcher, options)
          return realWait(url => {
            if (url.pathname === '/waiting') inspectedInitial()
            return matcher(url)
          }, options)
        })
        const route = '/RECEIPT/ORDER%2F42'
        const next = '/receipt/order%2f42?code=Pre%2BSeed#Part%2FOne'
        const completion = expect(canonical(page, pathnameOperation, { route })).resolves.toBeUndefined()
        try {
          await sawInitial
          await expect(canonical(page, nativeOperation.fullUrl, { expected: origin + next })).rejects.toMatchObject({
            code: 'operation_assertion_failed',
          })
          await page.evaluate(next => history.replaceState(null, '', next), next)
          await completion
        } finally {
          observedWait.mockRestore()
        }
        // Trigger a fixture route change only after the real settling helper begins observing the DOM.
        await page.evaluate(() => {
          const observe = MutationObserver.prototype.observe
          MutationObserver.prototype.observe = function (node, options) {
            observe.call(this, node, options)
            if (node === document && options?.subtree && options.childList && options.attributes) {
              MutationObserver.prototype.observe = observe
              history.replaceState(null, '', '/another-receipt')
              document.body.append(' Changed while settling.')
            }
          }
        })
        await expect(canonical(page, pathnameOperation, { route })).rejects.toMatchObject({
          code: 'operation_assertion_failed',
        })
        expect(page.url()).toBe(origin + '/another-receipt')
      }),
    15000,
  )
  it.each(['playwright', 'selenium'] as const)(
    'runs the emitted %s predicates through the same redirect',
    async target => {
      const checks = urlChecks(origin)
      for (const single of [undefined, ...checks.filter(c => !c.pass)]) {
        const selected = single ? [single, checks[0]!] : checks.filter(c => c.pass)
        const compiled = compileNativePlan(
          { version: 1, baseUrl: origin + '/checkout', steps: [navigate, ...selected.map(urlStep)] },
          target,
        )
        const file = path.join(directory, compiled.filename)
        await writeFile(file, compiled.source)
        const result = await exec(process.execPath, [file], {
          timeout: 30000,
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
        expect(result.code, result.stdout).toBe(single ? 1 : 0)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({
          target,
          planHash: compiled.planHash,
          status: single ? 'FAILED' : 'PASSED',
          steps: [
            { stepId: 'open', status: 'PASSED' },
            ...selected.map((check, index) =>
              single && index > 0
                ? { stepId: check.id, status: 'SKIPPED' }
                : {
                    stepId: check.id,
                    expected: check.expected,
                    status: check.pass ? 'PASSED' : 'FAILED',
                    observed: check.pass
                      ? 'The current URL matched the approved expectation.'
                      : 'The current URL did not match the approved expectation.',
                  },
            ),
          ],
        })
      }
    },
    90000,
  )
})
