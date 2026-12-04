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
const liveValue = '  Café 雪  '
const multilineValue = '  Courrier “42”\n雪  '
const observedOnly = 'private-fixture-value'
const html = `<!doctype html><meta charset="utf-8">
<label for="buyer" id="label">Guest</label><input id="buyer" value="original markup">
<label for="note" id="note-label">Receipt note</label><textarea id="note">nonempty original text</textarea>
<textarea id="memo">old note</textarea>
<select id="delivery"><option value="markup" selected>Standard</option><option value="">Collect</option></select>
<select id="choice"><option value="">Choose</option><option value="雪">Collect in store</option></select>
<input id="private" value="${observedOnly}">
<div id="blank"></div><div id="spaces">  </div><div id="descendant" hidden><span>nested text</span></div>
<input class="duplicate"><input class="duplicate">
<script>
document.querySelector('#buyer').value = ${JSON.stringify(liveValue)}
document.querySelector('#note').value = ''
document.querySelector('#memo').value = ${JSON.stringify(multilineValue)}
document.querySelector('#blank').value = 'only control elements read this field'
document.querySelector('#delivery').selectedIndex = 1
document.querySelector('#choice').selectedIndex = 1
</script>`
type Check = {
  stepId: string
  operationId: string
  version: '1'
  locatorMode: 'strict'
  inputs: Record<string, string | boolean>
}
function value(stepId: string, target: string, expected: string): Check {
  return {
    stepId,
    operationId: 'browser.assertions.value',
    version: '1',
    locatorMode: 'strict',
    inputs: { target, value: expected },
  }
}
function empty(stepId: string, elementName: string, expected: boolean): Check {
  return {
    stepId,
    operationId: 'browser.element.state.assertion.assert.element.empty',
    version: '1',
    locatorMode: 'strict',
    inputs: { elementName, expected },
  }
}
const passing = [
  value('live-input', '#buyer', liveValue),
  empty('input-has-value', '#buyer', false),
  value('multiline-textarea', '#memo', multilineValue),
  empty('label-uses-its-own-text', '#note-label', false),
  value('cleared-textarea', '#note', ''),
  empty('textarea-is-empty', '#note', true),
  value('empty-option', '#delivery', ''),
  empty('empty-selected-value', '#delivery', true),
  value('selected-value', '#choice', '雪'),
  empty('selection-has-value', '#choice', false),
  empty('empty-div', '#blank', true),
  empty('untrimmed-text', '#spaces', false),
  empty('hidden-descendant-text', '#descendant', false),
]
type Boundary = {
  check: Check
  legacy: 'PASSED' | 'operation_assertion_failed' | 'operation_locator_cardinality'
  native: 'FAILED' | 'ERROR'
  reason?: string
}
const unsupported = 'The selector did not resolve directly to an HTML input, textarea, or select.'
const cardinality = 'The selector did not resolve to exactly one element.'
const boundaries: Boundary[] = [
  {
    check: value('untrimmed-input', '#buyer', liveValue.trim()),
    legacy: 'operation_assertion_failed',
    native: 'FAILED',
  },
  {
    check: value('unicode-is-literal', '#buyer', liveValue.normalize('NFD')),
    legacy: 'operation_assertion_failed',
    native: 'FAILED',
  },
  {
    check: value('private-mismatch', '#private', 'approved value'),
    legacy: 'operation_assertion_failed',
    native: 'FAILED',
  },
  { check: empty('empty-mismatch', '#note', false), legacy: 'operation_assertion_failed', native: 'FAILED' },
  { check: empty('nonempty-mismatch', '#spaces', true), legacy: 'operation_assertion_failed', native: 'FAILED' },
  // Playwright inputValue retargets an associated label; native v5 accepts only the selected control itself.
  { check: value('associated-label', '#label', liveValue), legacy: 'PASSED', native: 'ERROR', reason: unsupported },
  {
    check: value('wrong-element', '#blank', ''),
    legacy: 'operation_assertion_failed',
    native: 'ERROR',
    reason: unsupported,
  },
  {
    check: value('missing-target', '#absent', ''),
    legacy: 'operation_locator_cardinality',
    native: 'ERROR',
    reason: cardinality,
  },
  {
    check: empty('duplicate-target', '.duplicate', true),
    legacy: 'operation_locator_cardinality',
    native: 'ERROR',
    reason: cardinality,
  },
]

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('loopback form assertions', () => {
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(html),
  )
  let directory: string
  let baseUrl: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-form-assertions-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback address')
    baseUrl = 'http://127.0.0.1:' + address.port + '/checkout'
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })
  it('reads live DOM values and raw text using the canonical Cucumber handlers', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      await page.goto(baseUrl)
      const run = (check: Check) =>
        executeBrowserOperation(check.operationId + '@1', {
          world: { page },
          inputs: check.inputs,
          baseUrl,
          resolveLocator: ref => page.locator(String(ref)),
          resolveSelector: ref => String((ref as { id: string }).id),
        })
      for (const check of passing) await run(check)
      for (const { check, legacy } of boundaries) {
        if (legacy === 'PASSED') await run(check)
        else await expect(run(check), check.stepId).rejects.toMatchObject({ code: legacy })
      }
    } finally {
      await browser.close()
    }
  }, 45000)
  it.each(['playwright', 'selenium'] as const)(
    'runs the reviewed form checks in the generated %s script',
    async target => {
      const open = { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }
      const tail = empty('after-boundary', '#blank', true)
      for (const boundary of [undefined, ...boundaries]) {
        const checks = boundary ? [boundary.check, tail] : passing
        const emitted = compileNativePlan({ version: 1, baseUrl, steps: [open, ...checks] }, target)
        expect(emitted.compiler.version).toBe('5')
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
        const status = boundary?.native ?? 'PASSED'
        expect(result.code, result.stdout).toBe(status === 'PASSED' ? 0 : status === 'FAILED' ? 1 : 2)
        expect(result.stdout).not.toContain(observedOnly)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({ target, planHash: emitted.planHash, status })
        expect(report.steps.map((row: { stepId: string; status: string }) => [row.stepId, row.status])).toEqual([
          ['open', 'PASSED'],
          ...checks.map((check, index) => [check.stepId, boundary && index > 0 ? 'SKIPPED' : status]),
        ])
        for (const [index, check] of checks.entries()) {
          if (boundary && index > 0) break
          expect(report.steps[index + 1].expected).toBe(
            check.inputs.value ?? (check.inputs.expected ? 'Empty' : 'Not empty'),
          )
        }
        if (boundary?.check.stepId === 'untrimmed-input' || boundary?.check.stepId === 'unicode-is-literal')
          expect(result.stdout).not.toContain(JSON.stringify(liveValue))
        if (boundary?.reason) expect(report.steps[1].observed).toBe(boundary.reason)
      }
    },
    180000,
  )
})
