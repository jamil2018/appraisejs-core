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
const checkedId = 'browser.assertions.checked'
const visibleId = 'browser.assertions.visible'
const hiddenId = 'browser.assertions.hidden'
const observedOnly = 'synthetic-unreported-dom-value'
const html = `<!doctype html><meta charset="utf-8"><style>
.contents{display:contents}
#pseudo-only::before,#pseudo-box::before{content:"generated"}
</style>
<input id="live-on" type="checkbox" value="${observedOnly}" aria-checked="false">
<input id="live-off" type="checkbox" checked aria-checked="true">
<input id="invisible-check" type="checkbox" checked hidden>
<label for="live-on" id="label">Receipt</label>
<div id="aria" role="checkbox" aria-checked="true">Receipt</div><input id="text" value="${observedOnly}">
<input id="first-radio" type="radio" name="slot" checked><input id="chosen-radio" type="radio" name="slot">
<div id="opaque" style="opacity:0">transparent</div><span id="offscreen" style="position:absolute;left:-99999px">outside</span>
<div class="contents" id="contents-text">rendered text</div>
<div class="contents" id="contents-child"><span class="contents"><b>rendered child</b></span></div>
<div id="contents-hidden" class="contents"><span hidden>no box</span></div>
<div>A<span class="contents" id="space-between"> </span>B</div>
<div><span class="contents" id="space-alone"> </span></div>
<div><span class="contents" id="pseudo-only"></span></div><span id="pseudo-box"></span>
<div hidden><span id="hidden-child">hidden</span></div>
<div style="visibility:hidden"><span id="css-hidden">hidden</span><span id="css-restored" style="visibility:visible">visible</span></div>
<details><summary id="summary">options</summary><span id="closed-detail">outside summary</span></details>
<div id="zero-width" style="width:0;height:7px"></div><div id="zero-height" style="height:0;width:7px"></div>
<input type="checkbox" class="duplicate"><div id="host"></div>
<script>
const on=document.getElementById('live-on'),off=document.getElementById('live-off')
on.checked=true; on.indeterminate=true; off.checked=false; off.indeterminate=true
document.getElementById('chosen-radio').checked=true
document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<input id="shadow-check" type="checkbox" checked><button id="shadow-button">OK</button><input class="duplicate" type="checkbox">'
</script>`

type Check = {
  stepId: string
  operationId: string
  version: '1'
  locatorMode: 'strict'
  inputs: Record<string, string | boolean>
}
function checked(stepId: string, target: string, checked: boolean): Check {
  return { stepId, operationId: checkedId, version: '1', locatorMode: 'strict', inputs: { target, checked } }
}
function visible(stepId: string, target: string): Check {
  return { stepId, operationId: visibleId, version: '1', locatorMode: 'strict', inputs: { target } }
}
const open = { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }
const passing = [
  checked('indeterminate-on', '#live-on', true),
  checked('indeterminate-off', '#live-off', false),
  checked('hidden-on', '#invisible-check', true),
  checked('old-radio', '#first-radio', false),
  checked('selected-radio', '#chosen-radio', true),
  checked('shadow-control', '#shadow-check', true),
  ...[
    'opaque',
    'offscreen',
    'contents-text',
    'contents-child',
    'space-between',
    'pseudo-box',
    'css-restored',
    'summary',
    'shadow-button',
  ].map(id => visible(id, '#' + id)),
]
const wrongType = 'The selector did not resolve directly to an HTML checkbox or radio input.'
const cardinality = 'The selector did not resolve to exactly one element.'
type Case = {
  check: Check
  legacy: 'PASSED' | 'operation_assertion_failed' | 'operation_locator_cardinality'
  native: 'FAILED' | 'ERROR'
  reason?: string
}
const boundaries: Case[] = [
  { check: checked('checked-mismatch', '#live-on', false), legacy: 'operation_assertion_failed', native: 'FAILED' },
  { check: checked('unchecked-mismatch', '#live-off', true), legacy: 'operation_assertion_failed', native: 'FAILED' },
  { check: checked('label', '#label', true), legacy: 'PASSED', native: 'ERROR', reason: wrongType },
  { check: checked('aria-checkbox', '#aria', true), legacy: 'PASSED', native: 'ERROR', reason: wrongType },
  {
    check: checked('text-input', '#text', false),
    legacy: 'operation_assertion_failed',
    native: 'ERROR',
    reason: wrongType,
  },
  ...[
    'contents-hidden',
    'space-alone',
    'pseudo-only',
    'hidden-child',
    'css-hidden',
    'closed-detail',
    'zero-width',
    'zero-height',
    'invisible-check',
  ].map(id => ({
    check: visible(id, '#' + id),
    legacy: 'operation_assertion_failed' as const,
    native: 'FAILED' as const,
  })),
  ...[
    visible('absent-visible', '#missing'),
    checked('absent-unchecked', '#missing', false),
    visible('ambiguous-visible', '.duplicate'),
    checked('ambiguous-unchecked', '.duplicate', false),
  ].map(check => ({
    check,
    legacy: 'operation_locator_cardinality' as const,
    native: 'ERROR' as const,
    reason: cardinality,
  })),
]

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('loopback checked state and visibility', () => {
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(html),
  )
  let directory: string
  let baseUrl: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-control-state-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback fixture')
    baseUrl = 'http://127.0.0.1:' + address.port + '/checkout'
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })

  it('checks canonical Cucumber control handlers, including collection-based hidden', async () => {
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
      await run({ ...visible('absent-hidden', '#missing'), operationId: hiddenId })
    } finally {
      await browser.close()
    }
  }, 45000)

  it.each(['playwright', 'selenium'] as const)(
    'qualifies checked and positive visibility through emitted %s source',
    async target => {
      const hidden = { ...visible('absent-hidden', '#missing'), operationId: hiddenId, locatorMode: undefined }
      expect(() => compileNativePlan({ version: 1, baseUrl, steps: [open, hidden] }, target)).toThrow(
        /requires its qualified locator mode/,
      )
      const tail = visible('after-boundary', '#summary')
      for (const boundary of [undefined, ...boundaries]) {
        const checks = boundary ? [boundary.check, tail] : passing
        const emitted = compileNativePlan({ version: 1, baseUrl, steps: [open, ...checks] }, target)
        expect(emitted.compiler.version).toBe('7')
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
          const isVisible = check.operationId === visibleId
          const relation = isVisible ? 'visibility' : 'checked state'
          expect(report.steps[index + 1]).toMatchObject({
            expected: isVisible ? 'Visible' : check.inputs.checked ? 'Checked' : 'Unchecked',
            observed:
              boundary?.reason ??
              (status === 'FAILED'
                ? `The target did not satisfy the approved ${relation} check.`
                : `The target satisfied the approved ${relation} check.`),
          })
        }
      }
    },
    180000,
  )
})
