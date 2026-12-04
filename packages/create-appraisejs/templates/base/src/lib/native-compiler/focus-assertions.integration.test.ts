import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { compileNativePlan, nativeOperation } from './compiler'

const exec = promisify(execFile)
const operationId = 'browser.element.state.assertion.assert.element.focused'
const ready = 'Focus fixture ready'
const cardinality = 'The selector did not resolve to exactly one element.'
const fixture = `<!doctype html><meta charset="utf-8"><title>Uninitialized</title>
<input id="direct"><input id="idle" class="duplicate"><div id="outer"></div>
<script>
const direct = document.querySelector('#direct')
const outer = document.querySelector('#outer')
const outerRoot = outer.attachShadow({mode:'open'})
outerRoot.innerHTML = '<div id="nested"></div>'
const nested = outerRoot.getElementById('nested')
const nestedRoot = nested.attachShadow({mode:'open'})
nestedRoot.innerHTML = '<input id="inner"><input class="duplicate">'
const inner = nestedRoot.getElementById('inner')
if (location.pathname === '/shadow') {
  inner.focus()
  if (document.activeElement === outer && outerRoot.activeElement === nested && nestedRoot.activeElement === inner)
    document.title = ${JSON.stringify(ready)}
} else {
  direct.focus()
  if (document.activeElement === direct) document.title = ${JSON.stringify(ready)}
}
</script>`

function check(stepId: string, elementName: string, expected: boolean) {
  return { stepId, operationId, version: '1', locatorMode: 'strict', inputs: { elementName, expected } }
}
const cases: Array<{
  route: 'light' | 'shadow'
  checks: ReturnType<typeof check>[]
  outcome: 'PASSED' | 'FAILED' | 'ERROR'
}> = [
  {
    route: 'light',
    outcome: 'PASSED',
    checks: [
      check('direct-focus', '#direct', true),
      check('idle', '#idle', false),
      check('inactive-host', '#outer', false),
    ],
  },
  {
    route: 'shadow',
    outcome: 'PASSED',
    checks: [
      check('document-focus', '#outer', true),
      check('nested-host', '#nested', false),
      check('shadow-input', '#inner', false),
      check('inactive-direct', '#direct', false),
    ],
  },
  { route: 'light', outcome: 'FAILED', checks: [check('focused-expected-idle', '#direct', false)] },
  { route: 'shadow', outcome: 'FAILED', checks: [check('inner-expected-document-focus', '#inner', true)] },
  { route: 'shadow', outcome: 'ERROR', checks: [check('missing-expected-idle', '#missing', false)] },
  { route: 'shadow', outcome: 'ERROR', checks: [check('duplicate-across-roots', '.duplicate', false)] },
]

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('loopback document focus assertions', () => {
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(fixture),
  )
  let directory: string
  let origin: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-focus-assertions-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback address')
    origin = 'http://127.0.0.1:' + address.port
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })
  it('compares canonical Cucumber focus with document.activeElement', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      for (const { route, checks, outcome } of cases) {
        const baseUrl = origin + '/' + route
        await page.goto(baseUrl)
        expect(await page.title()).toBe(ready)
        for (const c of checks) {
          const run = executeBrowserOperation(operationId + '@1', {
            world: { page },
            baseUrl,
            inputs: c.inputs,
            resolveLocator: ref => page.locator(String(ref)),
            resolveSelector: ref => String((ref as { id: string }).id),
          })
          if (outcome === 'PASSED') await run
          else
            await expect(run, c.stepId).rejects.toMatchObject({
              code: outcome === 'ERROR' ? 'operation_locator_cardinality' : 'operation_assertion_failed',
            })
        }
      }
    } finally {
      await browser.close()
    }
  }, 45000)
  it.each(['playwright', 'selenium'] as const)(
    'runs compiled focus assertions in %s',
    async target => {
      const open = { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }
      const verifyFocus = {
        stepId: 'verify-fixture',
        operationId: nativeOperation.title,
        version: '1',
        inputs: { expected: ready },
      }
      const tail = check('tail', '#idle', false)
      for (const { route, checks, outcome } of cases) {
        const baseUrl = origin + '/' + route
        const emitted = compileNativePlan({ version: 1, baseUrl, steps: [open, verifyFocus, ...checks, tail] }, target)
        expect(emitted.compiler.version).toBe('6')
        const file = path.join(directory, emitted.filename)
        await writeFile(file, emitted.source)
        const result = await exec(process.execPath, [file], {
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
        expect(result.code, result.stdout).toBe(outcome === 'PASSED' ? 0 : outcome === 'FAILED' ? 1 : 2)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({ target, planHash: emitted.planHash, status: outcome })
        expect(report.steps.map((row: { stepId: string; status: string }) => [row.stepId, row.status])).toEqual([
          ['open', 'PASSED'],
          ['verify-fixture', 'PASSED'],
          ...checks.map(c => [c.stepId, outcome]),
          ['tail', outcome === 'PASSED' ? 'PASSED' : 'SKIPPED'],
        ])
        for (const [index, c] of checks.entries()) {
          expect(report.steps[index + 2]).toMatchObject({
            expected: c.inputs.expected ? 'Focused' : 'Not focused',
            observed:
              outcome === 'ERROR'
                ? cardinality
                : outcome === 'FAILED'
                  ? 'The target did not satisfy the approved focus state check.'
                  : 'The target satisfied the approved focus state check.',
          })
        }
      }
    },
    90000,
  )
})
