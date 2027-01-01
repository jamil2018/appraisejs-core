import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import catalog from '../../../packages/cucumber-runtime/src/operations/definitions.json'
import { expandedPlaywrightFunctions } from './playwright-coverage'
import { nativePlaywrightOperationIds, preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { parsePlaywrightNativeResult } from './playwright-result'

const exec = promisify(execFile)
const operation = (
  operationId: string,
  inputs: PlaywrightArtifactStep['inputs'],
  index: number,
): PlaywrightArtifactStep => ({
  operationId,
  inputs,
  version: '1',
  stepId: 'step-' + index,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
})
const prepare = (steps: PlaywrightArtifactStep[]) =>
  preparePlaywrightArtifact({
    cases: [{ caseId: 'coverage-case', scenarioRevisionId: 'coverage-revision', title: 'Expanded Actions', steps }],
  })
const open = operation('browser.navigation.goto', { url: '/form' }, 0)
describe('expanded native Playwright action preparation', () => {
  it('prepares every registered expanded Action against canonical metadata, directly and without runtime dispatch', async () => {
    const approved = Object.keys(expandedPlaywrightFunctions)
    const cases = approved.map((id, index) => {
      const definition = catalog.find(row => row.id === id)!
      expect(definition.handler.id).toBe(id)
      const sample: PlaywrightArtifactStep['inputs'] = {}
      for (const p of definition.inputs) {
        sample[p.name] =
          p.type === 'number' ? 1 : p.type === 'boolean' ? true : p.type === 'locator' ? '#target' : 'sample'
      }
      if (id === 'browser.browser.assertion.assert.full.url') sample.expected = 'https://example.invalid/checkout'
      if (id.endsWith('wait.for.load.state')) sample.state = 'domcontentloaded'
      if (id.endsWith('wait.for.response')) sample.status = 200
      return operation(id, sample, index + 1)
    })
    const artifact = prepare([open, ...cases])
    expect(artifact.stepMappings).toHaveLength(cases.length + 1)
    expect(nativePlaywrightOperationIds.every(id => catalog.some(row => row.id === id))).toBe(true)
    const code = artifact.files.find(f => f.path === 'actions.cjs')!.source
    for (const { name } of Object.values(expandedPlaywrightFunctions)) expect(code).toContain('async function ' + name)
    expect(code).not.toMatch(/cucumber|CustomWorld|executeBrowserOperation/)
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-coverage-syntax-'))
    try {
      for (const f of artifact.files.filter(f => f.path.endsWith('.cjs'))) {
        const name = path.join(root, f.path)
        await mkdir(path.dirname(name), { recursive: true })
        await writeFile(name, f.source)
        await exec(process.execPath, ['--check', name])
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 30000)
  it('rejects wrong canonical inputs and unsupported privileged/stateful contracts', () => {
    for (const [id, inputs] of [
      ['browser.viewport.set', { width: 0, height: 1 }],
      ['browser.forms.select.dropdown.option.by.index', { elementName: '#target', index: 1.5 }],
      ['browser.synchronization.wait.for.load.state', { state: 'complete' }],
      ['browser.forms.fill.configured.credential', { target: '#password', value: 'must-not-inline' }],
      [
        'browser.structured.operations.run.structured.page.operation',
        { operation: 'anything', argumentsJson: '[]', optionsJson: '{}' },
      ],
      ['browser.forms.upload.file', { filePath: '/tmp/file', elementName: '#file' }],
    ] as Array<[string, PlaywrightArtifactStep['inputs']]>)
      expect(() => prepare([open, operation(id, inputs, 1)])).toThrow()
  })
})

const exercised: Array<[string, PlaywrightArtifactStep['inputs']]> = [
  ['browser.viewport.set', { width: 1000, height: 700 }],
  ['browser.browser.assertion.assert.url.contains', { expected: '/form' }],
  ['browser.waits.page-ready', {}],
  ['browser.synchronization.wait.for.load.state', { state: 'domcontentloaded' }],
  ['browser.keyboard.focus', { target: '#name' }],
  ['browser.element.state.assertion.assert.element.focused', { elementName: '#name', expected: true }],
  ['browser.keyboard.type.text.sequentially', { elementName: '#name', value: 'Ada', delay: 0 }],
  ['browser.synchronization.wait.for.input.value', { elementName: '#name', expectedValue: 'Ada' }],
  ['browser.assertions.value', { target: '#name', value: 'Ada' }],
  ['browser.pointer.blur.element', { elementName: '#name' }],
  ['browser.element.state.assertion.assert.element.focused', { elementName: '#name', expected: false }],
  ['browser.input.clear', { elementName: '#name' }],
  ['browser.element.state.assertion.assert.element.empty', { elementName: '#name', expected: true }],
  ['browser.element.state.assertion.assert.element.editable', { elementName: '#name', expected: true }],
  ['browser.forms.fill.date.input', { elementName: '#date', value: '2026-12-31' }],
  ['browser.assertions.value', { target: '#date', value: '2026-12-31' }],
  ['browser.forms.fill.content.editable.element', { elementName: '#editable', value: 'note' }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#editable', elementText: 'note', shouldEqual: true },
  ],
  ['browser.input.check', { elementName: '#terms' }],
  ['browser.assertions.checked', { target: '#terms', checked: true }],
  ['browser.input.uncheck', { elementName: '#terms' }],
  ['browser.assertions.checked', { target: '#terms', checked: false }],
  ['browser.forms.choose.radio.control', { elementName: '#radio' }],
  ['browser.assertions.checked', { target: '#radio', checked: true }],
  ['browser.forms.select.dropdown.option.by.index', { elementName: '#color', index: 1 }],
  ['browser.assertions.value', { target: '#color', value: 'blue' }],
  ['browser.forms.select.dropdown.option.by.label', { elementName: '#color', label: 'Red' }],
  ['browser.assertions.value', { target: '#color', value: 'red' }],
  ['browser.forms.select.dropdown.option.by.value', { elementName: '#color', value: 'blue' }],
  ['browser.assertions.value', { target: '#color', value: 'blue' }],
  ['browser.input.select.dropdown.option', { elementName: '#color', optionName: 'red' }],
  ['browser.assertions.value', { target: '#color', value: 'red' }],
  [
    'browser.element.property.assertion.assert.element.attribute',
    { elementName: '#name', attribute: 'data-kind', expected: 'customer' },
  ],
  [
    'browser.element.property.assertion.assert.element.class',
    { elementName: '#name', className: 'inputClass', shouldHave: true },
  ],
  [
    'browser.element.property.assertion.assert.element.css.property',
    { elementName: '#name', property: 'display', expected: 'inline-block' },
  ],
  ['browser.element.state.assertion.assert.element.attached', { elementName: '#missing', expected: false }],
  ['browser.assertions.hidden', { target: '#missing' }],
  ['browser.assertions.visibility', { elementName: '#name', isVisible: true }],
  ['browser.active.state.assertion.assert.element.active', { elementName: '#name', isActive: true }],
  ['browser.assertions.no-horizontal-overflow', {}],
  ['browser.browser.state.set.browser.cookie', { name: 'theme', value: 'blue' }],
  ['browser.browser.assertion.assert.browser.cookie', { name: 'theme', expected: 'blue' }],
  ['browser.browser.state.clear.browser.cookies', {}],
  ['browser.browser.assertion.assert.browser.cookie', { name: 'theme', expected: '' }],
  ['browser.browser.state.set.local.storage.value', { key: 'theme', value: 'blue' }],
  ['browser.browser.assertion.assert.local.storage.value', { key: 'theme', expected: 'blue' }],
  ['browser.browser.state.set.session.storage.value', { key: 'theme', value: 'red' }],
  ['browser.browser.assertion.assert.session.storage.value', { key: 'theme', expected: 'red' }],
  ['browser.browser.state.clear.web.storage', {}],
  ['browser.browser.assertion.assert.local.storage.value', { key: 'theme', expected: '' }],
  ['browser.browser.assertion.assert.session.storage.value', { key: 'theme', expected: '' }],
  [
    'browser.tabs.frames.dialogs.fill.element.inside.frame',
    { frameName: '#frame', elementName: '#field', value: 'inside' },
  ],
  ['browser.tabs.frames.dialogs.click.element.inside.frame', { frameName: '#frame', elementName: '#apply' }],
  ['browser.synchronization.wait.for.element.text', { elementName: '#status', expectedText: 'inside' }],
  ['browser.tabs.frames.dialogs.click.and.switch.to.popup', { elementName: '#popup' }],
  ['browser.browser.assertion.assert.page.title', { expected: 'Popup' }],
  ['browser.tabs.frames.dialogs.switch.browser.tab', { index: 0 }],
  ['browser.browser.assertion.assert.page.title', { expected: 'Form' }],
  ['browser.tabs.frames.dialogs.switch.browser.tab', { index: 1 }],
  ['browser.tabs.frames.dialogs.close.current.browser.tab', {}],
  ['browser.browser.assertion.assert.page.title', { expected: 'Form' }],
  ['browser.navigation.goto', { url: '/another' }],
  ['browser.navigation.go.back', {}],
  ['browser.wait.wait.for.url.route', { route: '/form' }],
  ['browser.browser.state.go.forward', {}],
  ['browser.synchronization.wait.for.url', { expected: '/another' }],
  ['browser.navigation.go.back', {}],
  ['browser.waits.timeout', { timeout: 1 }],
  ['browser.waits.duration', { duration: 0.01 }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#shipping', elementText: 'Free', shouldEqual: true },
  ],
]
const page = (shipping: string) => `<!doctype html><title>Form</title><style>#name{display:inline-block}</style>
<input id="name" class="inputClass other" data-kind="customer"><input id="date" type="date"><div id="editable" contenteditable></div>
<input id="terms" type="checkbox"><input id="radio" type="radio"><select id="color"><option value="red">Red</option><option value="blue">Blue</option></select>
<p id="status"></p><iframe id="frame" src="/frame"></iframe><a id="popup" target="_blank" href="/popup">popup</a><p id="shipping">${shipping}</p>`
function fixture(shipping: string) {
  return createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    switch (request.url) {
      case '/form':
        response.end(page(shipping))
        break
      case '/frame':
        response.end(
          '<input id="field"><button id="apply" onclick="parent.document.getElementById(\'status\').textContent=document.getElementById(\'field\').value">Apply</button>',
        )
        break
      case '/popup':
        response.end('<title>Popup</title>')
        break
      case '/another':
        response.end('<title>Another page</title>')
        break
      default:
        response.writeHead(404).end()
    }
  })
}
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'expanded physical Playwright browser Actions',
  () => {
    it('runs representative forms, state, storage, frame, tab and wait operations; detects changed target with exact reviewed source', async () => {
      const artifact = prepare([open, ...exercised.map(([id, inputs], index) => operation(id, inputs, index + 1))])
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-expanded-'))
      const good = fixture('Free'),
        bad = fixture('$10')
      try {
        for (const file of artifact.files) {
          const destination = path.join(root, file.path)
          await mkdir(path.dirname(destination), { recursive: true })
          await writeFile(destination, file.source)
        }
        await Promise.all(
          [good, bad].map(
            server =>
              new Promise<void>((resolve, reject) => {
                server.once('error', reject)
                server.listen(0, '127.0.0.1', resolve)
              }),
          ),
        )
        const expectedCases = [{ caseId: 'coverage-case', stepIds: artifact.stepMappings.map(s => s.stepId) }]
        for (const [server, exitCode] of [
          [good, 0],
          [bad, 1],
        ] as const) {
          const address = server.address()
          if (!address || typeof address === 'string') throw Error('Missing fixture address')
          const run = exec(process.execPath, [path.resolve('node_modules/@playwright/test/cli.js'), 'test'], {
            cwd: root,
            env: {
              ...process.env,
              NODE_PATH: path.resolve('node_modules'),
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
            },
            timeout: 90000,
          })
          if (exitCode === 0) await run
          else await expect(run).rejects.toMatchObject({ code: 1 })
          const projected = parsePlaywrightNativeResult({
            reportText: await readFile(path.join(root, 'test-results/report.json'), 'utf8'),
            exitCode,
            expectedCases,
          })
          expect(projected.cases[0].status).toBe(exitCode === 0 ? 'passed' : 'failed')
          expect(projected.cases[0].steps.slice(0, -1).every(s => s.status === 'passed')).toBe(true)
          expect(projected.cases[0].steps.at(-1)?.status).toBe(exitCode === 0 ? 'passed' : 'failed')
          for (const file of artifact.files)
            expect(await readFile(path.join(root, file.path), 'utf8')).toBe(file.source)
        }
      } finally {
        for (const server of [good, bad])
          if (server.listening)
            await new Promise<void>(resolve => {
              server.closeAllConnections()
              server.close(() => resolve())
            })
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
