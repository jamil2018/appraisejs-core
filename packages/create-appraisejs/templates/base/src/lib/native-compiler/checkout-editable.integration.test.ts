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
const operationId = 'browser.element.state.assertion.assert.element.editable'
const ready = 'Checkout receipt'
const cardinality = 'The selector did not resolve to exactly one element.'
const unsupported = 'The matched element is outside the qualified direct editable-state controls.'
const inputTypes = [
  'text',
  'search',
  'email',
  'tel',
  'url',
  'number',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
]
const fixture = `<!doctype html><meta charset="utf-8"><title>Checkout receipt</title>
<input id="ordinary" class="duplicate"><input id="readonly" readonly="false"><input disabled id="disabled" aria-disabled="false">
<input hidden id="hidden"><input id="aria-readonly" aria-readonly="true">
<input id="readonly-checkbox" type="checkbox" readonly>
<textarea id="note"></textarea><textarea id="readonly-note" readonly></textarea><textarea disabled id="disabled-note"></textarea>
<select id="delivery"></select><select id="readonly-select" readonly></select><select disabled id="disabled-select"></select>
<fieldset disabled>
  <legend><span><input id="first-legend"></span></legend>
  <legend><input id="later-legend"></legend><input id="outside-legend">
  <fieldset disabled><legend><input id="inner-first-legend"></legend></fieldset>
</fieldset>
<section aria-disabled="TrUe">
  <textarea id="ancestor"></textarea><div aria-disabled="FALSE"><select id="nearest-false"></select></div>
  <div id="shadow"></div>
</section>
${inputTypes.map(type => `<input type="${type}" id="input-${type}">`).join('')}
<label id="label" for="readonly">Item</label>
<input id="file" type="file"><input id="hidden-type" type="hidden"><input id="role" role="textbox" aria-readonly="true">
<div id="contenteditable" contenteditable="true"></div><div id="generic"></div>
<script>
document.getElementById('shadow').attachShadow({mode:'open'}).innerHTML =
  '<input id="shadow-inherited"><input id="shadow-false" aria-disabled="false"><input class="duplicate">'
for (const event of ['focusin','click','beforeinput','input','change']) {
  document.addEventListener(event, () => { document.title = 'Unexpected interaction' }, true)
}
</script>`
function journey(origin: string) {
  return [
    { stepId: 'open-checkout', operationId: nativeOperation.navigate, version: '1', inputs: {} },
    {
      stepId: 'receipt-url',
      operationId: nativeOperation.fullUrl,
      version: '1',
      inputs: { expected: origin + '/receipt' },
    },
    {
      stepId: 'receipt-path',
      operationId: nativeOperation.urlContains,
      version: '1',
      inputs: { expected: '/receipt' },
    },
    {
      ...check('readonly-still-enabled', '#readonly', true),
      operationId: 'browser.element.state.assertion.assert.element.enabled',
    },
  ]
}

function check(stepId: string, elementName: string, expected: boolean) {
  return { stepId, operationId, version: '1', locatorMode: 'strict', inputs: { elementName, expected } }
}
const passing = [
  ...inputTypes.map(type => check('qualified-' + type, '#input-' + type, true)),
  check('text-editable', '#ordinary', true),
  check('hidden-but-editable', '#hidden', true),
  check('readonly-present-regardless-of-value', '#readonly', false),
  check('native-disabled-wins', '#disabled', false),
  check('native-input-ignores-aria-readonly', '#aria-readonly', true),
  check('readonly-checkbox', '#readonly-checkbox', false),
  check('textarea', '#note', true),
  check('readonly-textarea', '#readonly-note', false),
  check('disabled-textarea', '#disabled-note', false),
  check('select', '#delivery', true),
  check('readonly-select', '#readonly-select', false),
  check('disabled-select', '#disabled-select', false),
  check('first-legend', '#first-legend', true),
  check('later-legend', '#later-legend', false),
  check('outside-legend', '#outside-legend', false),
  check('nearest-disabled-fieldset', '#inner-first-legend', true),
  check('aria-ancestor', '#ancestor', false),
  check('nearest-false', '#nearest-false', true),
  check('inherited-through-host', '#shadow-inherited', false),
  check('false-inside-host', '#shadow-false', true),
]
const boundaries = [
  {
    check: check('readonly-expected-editable', '#readonly', true),
    native: 'FAILED',
    legacy: 'operation_assertion_failed',
  },
  {
    check: check('editable-expected-readonly', '#ordinary', false),
    native: 'FAILED',
    legacy: 'operation_assertion_failed',
  },
  {
    check: check('missing-is-not-readonly', '#missing', false),
    native: 'ERROR',
    legacy: 'operation_locator_cardinality',
  },
  {
    check: check('duplicate-across-roots', '.duplicate', false),
    native: 'ERROR',
    legacy: 'operation_locator_cardinality',
  },
  { check: check('associated-label', '#label', false), native: 'ERROR', legacy: 'PASSED' },
  { check: check('explicit-native-role', '#role', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('contenteditable', '#contenteditable', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('file-input', '#file', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('hidden-input-type', '#hidden-type', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('generic-div', '#generic', true), native: 'ERROR', legacy: 'operation_assertion_failed' },
] as const

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('redirected loopback checkout editability', () => {
  const server = createServer((req, res) => {
    if (req.url === '/checkout') res.writeHead(302, { location: '/receipt' }).end()
    else if (req.url === '/receipt') res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(fixture)
    else res.writeHead(404).end()
  })
  let directory: string
  let origin: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-checkout-editable-'))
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
  it('follows the checkout redirect and characterizes the canonical editability checks', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      const run = (c: { operationId: string; inputs: Record<string, unknown> }) =>
        executeBrowserOperation(c.operationId + '@1', {
          world: { page },
          baseUrl: origin + '/checkout',
          inputs: c.inputs,
          resolveLocator: ref => page.locator(String(ref)),
          resolveSelector: ref => String((ref as { id: string }).id),
        })
      for (const c of journey(origin)) await expect(run(c), c.stepId).resolves.toBeUndefined()
      for (const c of passing) await expect(run(c), c.stepId).resolves.toBeUndefined()
      for (const { check: c, legacy } of boundaries) {
        if (legacy === 'PASSED') await expect(run(c), c.stepId).resolves.toBeUndefined()
        else await expect(run(c), c.stepId).rejects.toMatchObject({ code: legacy })
      }
      expect(await page.title()).toBe(ready)
    } finally {
      await browser.close()
    }
  }, 45000)
  it.each(['playwright', 'selenium'] as const)(
    'runs compiled checkout and editability assertions in %s',
    async target => {
      const checkout = journey(origin)
      const tail = {
        stepId: 'read-only-tail',
        operationId: nativeOperation.title,
        version: '1',
        inputs: { expected: ready },
      }
      const plans = [
        { checks: passing, outcome: 'PASSED', reason: '' },
        ...boundaries.map(edge => ({
          checks: [edge.check],
          outcome: edge.native,
          reason: edge.legacy === 'operation_locator_cardinality' ? cardinality : unsupported,
        })),
      ]
      for (const { checks, outcome, reason } of plans) {
        const emitted = compileNativePlan(
          { version: 1, baseUrl: origin + '/checkout', steps: [...checkout, ...checks, tail] },
          target,
        )
        expect(emitted.compiler.version).toBe('10')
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
          ...checkout.map(c => [c.stepId, 'PASSED']),
          ...checks.map(c => [c.stepId, outcome]),
          ['read-only-tail', outcome === 'PASSED' ? 'PASSED' : 'SKIPPED'],
        ])
        for (const [index, c] of checks.entries()) {
          expect(report.steps[index + checkout.length]).toMatchObject({
            expected: c.inputs.expected ? 'Editable' : 'Not editable',
            observed:
              outcome === 'ERROR'
                ? reason
                : outcome === 'FAILED'
                  ? 'The target did not satisfy the approved editable state check.'
                  : 'The target satisfied the approved editable state check.',
          })
        }
      }
    },
    90000,
  )
})
