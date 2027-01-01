import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import {
  nativeStructuredLocatorMethods,
  nativeStructuredPageMethods,
  structuredLocatorId,
  structuredPageId,
} from './playwright-structured'
import { parsePlaywrightNativeResult } from './playwright-result'
const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
function page(operation: string, args: unknown[] = [], opts: Record<string, unknown> = {}): Action {
  return [structuredPageId, { operation, argumentsJson: JSON.stringify(args), optionsJson: JSON.stringify(opts) }]
}
function locator(
  operation: string,
  elementName: string,
  args: unknown[] = [],
  opts: Record<string, unknown> = {},
): Action {
  return [
    structuredLocatorId,
    { operation, elementName, argumentsJson: JSON.stringify(args), optionsJson: JSON.stringify(opts) },
  ]
}
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Prepared native specialization',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
const open: Action = ['browser.navigation.goto', { url: '/' }]
const fixtureBytes = Buffer.from('structured fixture')
const fixtureBinding = {
  name: 'structure.txt',
  sha256: 'sha256:' + createHash('sha256').update(fixtureBytes).digest('hex'),
  base64: fixtureBytes.toString('base64'),
}
const fixtureRef = 'fixture:' + fixtureBinding.name + ':' + fixtureBinding.sha256

const actions: Action[] = [
  open,
  page('goto', ['/start'], { waitUntil: 'domcontentloaded' }),
  page('waitForURL', ['/start']),
  page('goBack'),
  page('goForward'),
  page('waitForURL', ['/start']),
  page('screenshot', [], { animations: 'disabled' }),
  page('setViewportSize', [{ width: 1024, height: 768 }]),
  page('waitForLoadState', ['load']),
  page('waitForTimeout', [10]),
  page('reload'),
  locator('focus', '#field'),
  locator('pressSequentially', '#field', ['abc'], { delay: 10 }),
  ['browser.assertions.value', { target: '#field', value: 'abc' }],
  locator('press', '#field', ['ControlOrMeta+A']),
  locator('press', '#field', ['Backspace']),
  ['browser.assertions.value', { target: '#field', value: '' }],
  locator('fill', '#field', ['Ada']),
  ['browser.store.store.text.input.text', { elementName: '#field', variableName: 'copied' }],
  locator('fill', '#field', [{ $stored: 'copied' }]),
  locator('dispatchEvent', '#dispatched', ['click', { bubbles: true }]),
  locator('tap', '#tap'),
  locator('setInputFiles', '#file', [fixtureRef]),
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#fixture', elementText: 'structure.txt', shouldEqual: true },
  ],
  locator('screenshot', '#double'),
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#tapresult', elementText: 'Tapped', shouldEqual: true },
  ],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#dispatchresult', elementText: 'Dispatched', shouldEqual: true },
  ],

  locator('selectText', '#field'),
  locator('blur', '#field'),
  ['browser.assertions.value', { target: '#field', value: 'Ada' }],
  locator('hover', '#double'),
  locator('dblclick', '#double'),
  locator('click', '#click'),
  locator('check', '#check'),
  locator('uncheck', '#check'),
  locator('selectOption', '#dropdown', [{ label: 'Second' }]),
  locator('scrollIntoViewIfNeeded', '#bottom'),
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#result', elementText: 'Ready:double:clicked:unchecked:second', shouldEqual: true },
  ],
]
it('specializes every safe method before approval and refuses unsupported generic dispatch', () => {
  const a = preparePlaywrightArtifact({ cases: [scenario('case', actions)], fixtures: [fixtureBinding] })
  const source = a.files.find(x => x.path === 'actions.cjs')!.source
  const specs = a.files
    .filter(x => x.path.endsWith('.spec.cjs'))
    .map(x => x.source)
    .join('\n')
  for (const method of nativeStructuredLocatorMethods) expect(source).toContain('.' + method + '(')
  for (const method of nativeStructuredPageMethods) expect(source).toContain('.' + method + '(')
  expect(source).not.toMatch(/input\.operation|argumentsJson|optionsJson|JSON\.parse|\[input\.operation\]|\beval\(/)
  expect(specs).toContain('actions.structuredLocatorClick')
  expect(specs).toContain('actions.structuredPageGoto')
  expect(specs).not.toContain('argumentsJson')
  expect(a).toEqual(preparePlaywrightArtifact({ cases: [scenario('case', actions)], fixtures: [fixtureBinding] }))
  for (const bad of [
    page('goto', ['https://example.invalid']),
    page('goto', ['//example.invalid']),
    page('goto', ['/safe'], { referer: 'https://example.invalid' }),
    page('goto', ['/safe?token=hidden']),
    page('goto', ['/safe'], { timeout: 0 }),
    page('waitForURL', ['/**']),
    page('goBack', ['bad']),
    page('goForward', ['bad']),
    page('screenshot', [], { path: '../escape.png' }),
    page('constructor'),
    page('setViewportSize', [{ width: 99999, height: 10 }]),
    locator('dispatchEvent', '#field', ['custom', { data: 'x' }]),
    locator('setInputFiles', '#field', ['/unowned.txt']),
    locator('screenshot', '#field', [], { path: '../out.png' }),
    locator('tap', '#field', [], { unknown: true }),
    locator('fill', '#field', [{ $stored: '../name' }]),
    locator('fill', '#password', ['literal']),
    locator('fill', '#field', ['value'], { force: { $stored: 'x' } }),
    locator('click', '#field', [], { timeout: 500000 }),
    locator('click', '#field', [], { unknown: true }),
    locator('click', '#field', [1]),
  ])
    expect(() => preparePlaywrightArtifact({ cases: [scenario('bad', [open, bad])] })).toThrow()
})
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical direct native structured specialization',
  () => {
    it('executes all admitted methods on identical source correct and changed fixture, preserving strict verdict', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-structured-'))
      function fixture(prefix: string) {
        return createServer((_req, res) => {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(`<!doctype html><title>Structured native</title><input id="field">
        <button id="double" ondblclick="window.doubled=true;update()">Double</button>
        <button id="click" onclick="window.clicked=true;update()">Click</button>
        <button id="tap" onclick="document.getElementById('tapresult').textContent='Tapped'">Tap</button>
        <button id="dispatched" onclick="document.getElementById('dispatchresult').textContent='Dispatched'">Dispatched</button><p id="tapresult"></p><p id="dispatchresult"></p>
        <input type="file" id="file" onchange="document.getElementById('fixture').textContent=this.files[0].name"><p id="fixture"></p>
        <input id="check" type="checkbox" onchange="update()">
        <select id="dropdown" onchange="update()"><option value="first">First</option><option value="second">Second</option></select>
        <p id="result"></p><div style="height:1400px">Scroll area</div><p id="bottom">Bottom</p>
        <script>function update(){document.getElementById('result').textContent='${prefix}:'+(window.doubled?'double':'missing')+':'+(window.clicked?'clicked':'missing')+':'+(document.getElementById('check').checked?'checked':'unchecked')+':'+document.getElementById('dropdown').value}update()</script>`)
        })
      }
      const good = fixture('Ready'),
        bad = fixture('Changed')
      try {
        await Promise.all(
          [good, bad].map(
            server =>
              new Promise<void>((resolve, reject) => {
                server.once('error', reject)
                server.listen(0, '127.0.0.1', resolve)
              }),
          ),
        )
        const c = scenario('case', actions)
        const artifact = preparePlaywrightArtifact({ cases: [c], fixtures: [fixtureBinding] })
        for (const [name, server, expected] of [
          ['good', good, 0],
          ['bad', bad, 1],
        ] as const) {
          const cwd = path.join(root, name)
          for (const f of artifact.files) {
            const p = path.join(cwd, f.path)
            await mkdir(path.dirname(p), { recursive: true })
            await writeFile(p, f.source)
          }
          const addr = server.address()
          if (!addr || typeof addr === 'string') throw Error('Missing fixture address')
          const execution = await exec(
            process.execPath,
            [path.resolve('node_modules/@playwright/test/cli.js'), 'test'],
            {
              cwd,
              timeout: 90000,
              env: {
                ...process.env,
                NODE_PATH: path.resolve('node_modules'),
                APPRAISE_ALLOW_CHANGES: 'true',
                APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
              },
            },
          ).then(
            result => ({ code: 0, ...result }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(expected)
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const result = parsePlaywrightNativeResult({
            reportText,
            exitCode: expected,
            expectedCases: [{ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }],
          })
          expect(result.cases[0].status).toBe(expected === 0 ? 'passed' : 'failed')
          expect(result.cases[0].steps.slice(0, -1).every(s => s.status === 'passed')).toBe(true)
          expect(result.cases[0].steps.at(-1)?.status).toBe(expected === 0 ? 'passed' : 'failed')
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
        }
      } finally {
        for (const server of [good, bad]) {
          server.closeAllConnections()
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        }
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
