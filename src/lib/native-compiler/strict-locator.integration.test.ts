import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { compileNativePlan, nativeOperation } from './compiler'

const exec = promisify(execFile)
const contains = 'browser.assertions.text-contains'
const equals = 'browser.text.assertion.assert.element.equals.text'
const attribute = 'browser.element.property.assertion.assert.element.attribute'
const classes = 'browser.element.property.assertion.assert.element.class'
const css = 'browser.element.property.assertion.assert.element.css.property'
const observedOnly = 'fixture-observed-only'
const literal = '  Résumé “42” 雪  '
const approved = (stepId: string, operationId: string, inputs: Record<string, boolean | string>) => ({
  stepId,
  operationId,
  inputs,
  version: '1',
  locatorMode: 'strict',
})
const open = { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} }
const full = (elementName: string, expected: string) => ({ elementName, attribute: 'data-result', expected })

const passing = [
  approved('hidden-text', nativeOperation.text, { target: '#secret', text: 'receipt' }),
  approved('empty-substring', nativeOperation.text, { target: '#empty', text: '' }),
  approved('shadow-child', contains, { elementName: '.proof', shouldContain: true, elementText: 'Résumé' }),
  approved('shadow-negative', contains, { elementName: '.proof', shouldContain: false, elementText: 'résumé' }),
  approved('exact-whitespace', equals, { elementName: '.proof', shouldEqual: true, elementText: literal }),
  approved('unequal-whitespace', equals, { elementName: '.proof', shouldEqual: false, elementText: literal.trim() }),
  approved('missing-attribute', attribute, full('#empty', '')),
  approved('literal-attribute', attribute, full('.proof', literal)),
  approved('class-token', classes, { elementName: '.proof', shouldHave: true, className: 'ready' }),
  approved('class-case', classes, { elementName: '.proof', shouldHave: false, className: 'Ready' }),
  // The canonical handler splits an absent class attribute into [''].
  approved('class-without-attribute', classes, { elementName: '#empty', shouldHave: true, className: '' }),
  approved('computed-style', css, { elementName: '.proof', property: 'color', expected: 'rgb(12, 34, 56)' }),
  approved('missing-property', css, { elementName: '.proof', property: '--missing', expected: '' }),
]
const failureCases = [
  approved('nonempty-required', contains, { elementName: '#empty', shouldContain: false, elementText: 'receipt' }),
  approved('equality-needs-text', equals, { elementName: '#empty', shouldEqual: true, elementText: '' }),
  approved('case-sensitive', nativeOperation.text, { target: '#secret', text: 'RECEIPT' }),
  approved('attribute-differs', attribute, full('#secret', 'approved')),
  approved('class-is-not-a-substring', classes, { elementName: '.proof', shouldHave: true, className: 'ead' }),
  approved('computed-style-differs', css, { elementName: '.proof', property: 'color', expected: 'red' }),
]
const cardinalityCases = [
  approved('never-present', attribute, full('#missing', '')),
  approved('mounts-on-next-task', nativeOperation.text, { target: '.late', text: 'arrived' }),
  approved('light-and-shadow', contains, { elementName: '.duplicate', shouldContain: true, elementText: 'one' }),
]
const originalReceipt = 'receipt-created'
const replacementReceipt = 'receipt-updated-on-replacement'
const replacementTrigger = 'replace-fixture-receipt'
function replacementSteps(expected: string) {
  const selector = '#changing-receipt'
  return [
    approved('before-replacement', attribute, full(selector, originalReceipt)),
    {
      stepId: 'replace-node',
      operationId: 'browser.browser.state.set.local.storage.value',
      version: '1',
      inputs: { key: replacementTrigger, value: 'replace' },
    },
    approved('after-replacement', attribute, full(selector, expected)),
    approved('tail', attribute, full('#empty', '')),
  ]
}
const replacementHtml = `<!doctype html><meta charset=utf-8><p id="empty"></p><span id="changing-receipt" data-result="${originalReceipt}"></span><script>
const originalNode = document.getElementById('changing-receipt')
const store = Storage.prototype.setItem
Storage.prototype.setItem = function (key, value) {
  store.call(this, key, value)
  if (this === localStorage && key === ${JSON.stringify(replacementTrigger)} && value === 'replace') {
    const replacement = document.createElement('span')
    replacement.id = originalNode.id
    replacement.setAttribute('data-result', ${JSON.stringify(replacementReceipt)})
    originalNode.replaceWith(replacement)
  }
}
</script>`
const html = `<!doctype html><meta charset=utf-8><p hidden id="secret" data-result="${observedOnly}">receipt ${observedOnly}</p>
<p id="empty"></p><p class="duplicate">one</p><div id="host"></div><script>
const shadow = host.attachShadow({mode:'open'})
shadow.innerHTML = '<div id="nested"></div><p class="duplicate">two</p>'
const nested = shadow.getElementById('nested').attachShadow({mode:'open'})
const el = document.createElement('span')
el.hidden = true
el.className = 'proof\\tready'
el.style.color = 'rgb(12, 34, 56)'
el.textContent = ${JSON.stringify(literal)}
el.setAttribute('data-result', ${JSON.stringify(literal)})
nested.append(el)
// A zero-match snapshot stays zero for that operation. A polling selector would observe the inserted node.
const select = document.querySelectorAll.bind(document)
document.querySelectorAll = function (selector) {
  const matches = select(selector)
  if (selector === '.late' && !matches.length) queueMicrotask(() => {
    const late = document.createElement('p')
    late.className = 'late'
    late.textContent = 'arrived'
    document.body.append(late)
  })
  return matches
}
</script>`

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('strict locator assertions on loopback Chromium', () => {
  const server = createServer((req, res) =>
    res
      .writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
      .end(req.url === '/replace' ? replacementHtml : html),
  )
  let baseUrl: string
  let directory: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-strict-locator-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback fixture')
    baseUrl = 'http://127.0.0.1:' + address.port + '/receipt'
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })
  function legacy(page: Page, url: string, current: { operationId: string; inputs: Record<string, unknown> }) {
    return executeBrowserOperation(current.operationId + '@1', {
      world: { page },
      baseUrl: url,
      inputs: current.inputs,
      resolveLocator: ref => page.locator(String(ref)),
      resolveSelector: ref => String((ref as { id: string }).id),
    })
  }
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
  it('exercises the strict canonical locator and reviewed selector resolver', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      await page.goto(baseUrl)
      for (const current of [...passing, ...failureCases, ...cardinalityCases]) {
        const run = legacy(page, baseUrl, current)
        if (cardinalityCases.includes(current))
          await expect(run, current.stepId).rejects.toMatchObject({ code: 'operation_locator_cardinality' })
        else if (failureCases.includes(current))
          await expect(run, current.stepId).rejects.toMatchObject({ code: 'operation_assertion_failed' })
        else await run
      }
    } finally {
      await browser.close()
    }
  }, 45000)
  it.each(['playwright', 'selenium'] as const)(
    'compares normalized outcomes from generated %s source',
    async target => {
      for (const failure of [undefined, ...failureCases, ...cardinalityCases]) {
        const tail = approved('after-failure', attribute, full('#empty', ''))
        const checks = failure ? [failure, tail] : passing
        const emitted = compileNativePlan({ version: 1, baseUrl, steps: [open, ...checks] }, target)
        expect(emitted.compiler.version).toBe('4')
        const result = await runEmitted(emitted)
        const status = failure ? (cardinalityCases.includes(failure) ? 'ERROR' : 'FAILED') : 'PASSED'
        expect(result.code, result.stdout).toBe(status === 'PASSED' ? 0 : status === 'FAILED' ? 1 : 2)
        expect(result.stdout).not.toContain(observedOnly)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({ target, status, planHash: emitted.planHash })
        expect(report.steps.map((row: { stepId: string; status: string }) => [row.stepId, row.status])).toEqual([
          ['open', 'PASSED'],
          ...checks.map((row, index) => [row.stepId, failure && index > 0 ? 'SKIPPED' : status]),
        ])
        if (failure) {
          const input = failure.inputs
          expect(report.steps[1].expected).toBe(input.expected ?? input.elementText ?? input.className ?? input.text)
          if (status === 'ERROR')
            expect(report.steps[1].observed).toBe('The selector did not resolve to exactly one element.')
        }
      }
    },
    180000,
  )
  it('resolves the replacement on the second read through the canonical Cucumber handlers', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      const url = new URL('/replace', baseUrl).href
      for (const expected of [replacementReceipt, originalReceipt]) {
        await page.goto(url)
        for (const current of replacementSteps(expected)) {
          const run = legacy(page, url, current)
          if (expected === originalReceipt && current.stepId === 'after-replacement') {
            await expect(run).rejects.toMatchObject({ code: 'operation_assertion_failed' })
            break
          }
          await run
        }
      }
    } finally {
      await browser.close()
    }
  }, 45000)

  it.each(['playwright', 'selenium'] as const)(
    'resolves a synchronously replaced node at the same selector through %s',
    async target => {
      const url = new URL('/replace', baseUrl).href
      for (const expected of [replacementReceipt, originalReceipt]) {
        const steps = [open, ...replacementSteps(expected)]
        const emitted = compileNativePlan({ version: 1, baseUrl: url, steps }, target)
        const result = await runEmitted(emitted)
        const failed = expected === originalReceipt
        expect(result.code, result.stdout).toBe(failed ? 1 : 0)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({ planHash: emitted.planHash, target, status: failed ? 'FAILED' : 'PASSED' })
        expect(report.steps.map((row: { stepId: string; status: string }) => [row.stepId, row.status])).toEqual([
          ['open', 'PASSED'],
          ['before-replacement', 'PASSED'],
          ['replace-node', 'PASSED'],
          ['after-replacement', failed ? 'FAILED' : 'PASSED'],
          ['tail', failed ? 'SKIPPED' : 'PASSED'],
        ])
        expect(report.steps[3].expected).toBe(expected)
        if (failed) {
          expect(report.steps[3].observed).toBe('The target did not satisfy the approved attribute equality check.')
          expect(result.stdout).not.toContain(replacementReceipt)
        }
      }
    },
    90000,
  )
})
