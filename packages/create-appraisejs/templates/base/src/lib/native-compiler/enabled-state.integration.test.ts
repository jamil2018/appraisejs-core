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
const operationId = 'browser.element.state.assertion.assert.element.enabled'
const ready = 'Enabled fixture ready'
const cardinality = 'The selector did not resolve to exactly one element.'
const unsupported = 'The matched element is outside the qualified direct enabled-state controls.'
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
const fixture = `<!doctype html><meta charset="utf-8"><title>Enabled fixture ready</title>
<button id="ordinary" class="duplicate">Checkout</button>
<button id="blocked" disabled aria-disabled="false"><span id="descendant">Checkout</span></button>
<input id="readonly" readonly><textarea id="textarea-disabled" disabled></textarea>
<label for="blocked" id="label">Checkout</label>
<select id="select-disabled" disabled>
  <option id="option-in-disabled-select">Standard</option>
  <optgroup id="group-disabled" label="More" disabled>
    <option id="option-in-disabled-group">Express</option>
  </optgroup>
</select>
<select><optgroup id="group-enabled" label="Available"><option id="option-disabled" disabled>Courier</option></optgroup></select>
<fieldset disabled>
  <legend><span><input id="first-legend"></span></legend>
  <legend><input id="later-legend"></legend>
  <input id="outside-legend"><fieldset><input id="nested-inherits"></fieldset>
  <fieldset disabled><legend><input id="inner-first-legend"></legend></fieldset>
</fieldset>
<section aria-disabled="TrUe">
  ${inputTypes.map(type => `<input type="${type}" id="aria-${type}">`).join('')}
  <input id="ancestor"><div aria-disabled="FALSE"><input id="nearest-false"></div>
  <button id="invalid-inherits" aria-disabled=" true "></button>
  <div id="shadow"></div>
</section>
<section aria-disabled=" true "><input id="invalid-alone"></section>
<div id="custom-button" role="button" aria-disabled="true"></div>
<div id="custom-checkbox" role="checkbox" aria-disabled="false"></div>
<div id="custom-radio" role="radio" aria-disabled="TRUE"></div>
<div id="custom-switch" role="switch"></div>
<input id="file" type="file"><span id="editable" role="button" contenteditable="true" aria-disabled="true"></span>
<div id="generic" aria-disabled="true"></div>
<div id="presentational" role="presentation" aria-disabled="true"></div>
<div id="fallback" role="unrecognized button" aria-disabled="true"></div>
<script>
document.getElementById('shadow').attachShadow({mode:'open'}).innerHTML =
  '<input id="shadow-inherited"><input id="shadow-false" aria-disabled="false"><input class="duplicate">'
for (const event of ['focusin','click','beforeinput','input','change']) {
  document.addEventListener(event, () => { document.title = 'Unexpected interaction' }, true)
}
</script>`

function check(stepId: string, elementName: string, expected: boolean) {
  return { stepId, operationId, version: '1', locatorMode: 'strict', inputs: { elementName, expected } }
}
const passing = [
  ...inputTypes.map(type => check('aria-disabled-' + type, '#aria-' + type, false)),
  check('enabled-button', '#ordinary', true),
  check('native-disabled-overrides-aria-false', '#blocked', false),
  check('readonly-remains-enabled', '#readonly', true),
  check('disabled-textarea', '#textarea-disabled', false),
  check('disabled-select', '#select-disabled', false),
  check('option-ignores-select-disabled', '#option-in-disabled-select', true),
  check('disabled-optgroup', '#group-disabled', false),
  check('option-inherits-optgroup', '#option-in-disabled-group', false),
  check('enabled-optgroup', '#group-enabled', true),
  check('own-option-disabled', '#option-disabled', false),
  check('first-legend', '#first-legend', true),
  check('later-legend', '#later-legend', false),
  check('outside-legend', '#outside-legend', false),
  check('outer-disabled-fieldset', '#nested-inherits', false),
  // Playwright only consults the nearest disabled fieldset. HTML :disabled still matches this input.
  check('nearest-disabled-fieldset-first-legend', '#inner-first-legend', true),
  check('case-insensitive-inherited-aria', '#ancestor', false),
  check('nearest-false-stops-inheritance', '#nearest-false', true),
  check('aria-whitespace-inherits', '#invalid-inherits', false),
  check('aria-whitespace-alone', '#invalid-alone', true),
  check('explicit-button', '#custom-button', false),
  check('explicit-checkbox', '#custom-checkbox', true),
  check('explicit-radio', '#custom-radio', false),
  check('explicit-switch', '#custom-switch', true),
  check('shadow-host-aria', '#shadow-inherited', false),
  check('shadow-local-false', '#shadow-false', true),
]

const boundaries = [
  { check: check('expected-enabled', '#blocked', true), native: 'FAILED', legacy: 'operation_assertion_failed' },
  { check: check('expected-disabled', '#ordinary', false), native: 'FAILED', legacy: 'operation_assertion_failed' },
  {
    check: check('missing-is-not-disabled', '#missing', false),
    native: 'ERROR',
    legacy: 'operation_locator_cardinality',
  },
  {
    check: check('duplicate-across-roots', '.duplicate', false),
    native: 'ERROR',
    legacy: 'operation_locator_cardinality',
  },
  { check: check('associated-label', '#label', false), native: 'ERROR', legacy: 'PASSED' },
  { check: check('descendant-of-button', '#descendant', false), native: 'ERROR', legacy: 'PASSED' },
  { check: check('unqualified-input-type', '#file', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('contenteditable-widget', '#editable', false), native: 'ERROR', legacy: 'PASSED' },
  { check: check('generic-div', '#generic', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('presentational-role', '#presentational', true), native: 'ERROR', legacy: 'PASSED' },
  { check: check('fallback-role-list', '#fallback', false), native: 'ERROR', legacy: 'PASSED' },
] as const

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('loopback direct enabled-state assertions', () => {
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(fixture),
  )
  let directory: string
  let origin: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-enabled-state-'))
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
  it('characterizes the canonical Cucumber handler and native CSS fieldset difference', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      await page.goto(origin)
      expect(await page.locator('#inner-first-legend').evaluate(el => el.matches(':disabled'))).toBe(true)
      const run = (c: ReturnType<typeof check>) =>
        executeBrowserOperation(operationId + '@1', {
          world: { page },
          baseUrl: origin,
          inputs: c.inputs,
          resolveLocator: ref => page.locator(String(ref)),
          resolveSelector: ref => String((ref as { id: string }).id),
        })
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
    'runs compiled enabled-state assertions in %s',
    async target => {
      const open = { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }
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
        const emitted = compileNativePlan({ version: 1, baseUrl: origin, steps: [open, ...checks, tail] }, target)
        expect(emitted.compiler.version).toBe('9')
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
          ...checks.map(c => [c.stepId, outcome]),
          ['read-only-tail', outcome === 'PASSED' ? 'PASSED' : 'SKIPPED'],
        ])
        for (const [index, c] of checks.entries()) {
          expect(report.steps[index + 1]).toMatchObject({
            expected: c.inputs.expected ? 'Enabled' : 'Disabled',
            observed:
              outcome === 'ERROR'
                ? reason
                : outcome === 'FAILED'
                  ? 'The target did not satisfy the approved enabled state check.'
                  : 'The target satisfied the approved enabled state check.',
          })
        }
      }
    },
    90000,
  )
})
