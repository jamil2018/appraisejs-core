import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { randomParityFunctions } from './playwright-parity'
import { parsePlaywrightNativeResult } from './playwright-result'

const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
const open: Action = ['browser.navigation.goto', { url: '/good' }]
const consoleCheck: Action = ['browser.assertions.no-console-errors', {}]
const networkCheck: Action = ['browser.assertions.no-failed-network-requests', {}]
const click: Action = ['browser.mouse.click', { target: '#popup' }]
const waitPopup: Action = ['browser.synchronization.wait.for.popup', { variableName: 'openedPage' }]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Native parity',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
const randomIds = Object.keys(randomParityFunctions)
const randomActions: Action[] = randomIds.flatMap((id, i): Action[] => [
  [id, { variableName: 'value' + i }],
  ['browser.data.diagnostics.log.stored.variable', { variableName: 'value' + i }],
  ['browser.input.fill.input.with.stored.value', { fieldName: '#field', variableName: 'value' + i }],
  [
    'browser.text.assertion.assert.element.contains.stored.variable.text',
    { elementName: '#echo', variableName: 'value' + i },
  ],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#validity', elementText: 'valid', shouldEqual: true },
  ],
])
const popupActions: Action[] = [
  click,
  waitPopup,
  ['browser.data.diagnostics.log.stored.variable', { variableName: 'openedPage' }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#main', elementText: 'Main', shouldEqual: true },
  ],
  ['browser.tabs.frames.dialogs.switch.browser.tab', { index: 1 }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#child', elementText: 'Popup', shouldEqual: true },
  ],
]
const goodActions: Action[] = [
  open,
  ['browser.assertions.accessible', { target: '#field' }],
  ['browser.assertions.persisted', { target: '#main' }],
  ...randomActions,
  ...popupActions,
  consoleCheck,
  networkCheck,
]
it('keeps Faker an exact optional dependency, refuses secret and unsupported artifact operations', () => {
  const plain = preparePlaywrightArtifact({ cases: [scenario('plain', [open, consoleCheck, networkCheck])] })
  const random = preparePlaywrightArtifact({ cases: [scenario('random', goodActions)] })
  const file = (a: typeof plain, p: string) => a.files.find(x => x.path === p)!.source
  expect(JSON.parse(file(plain, 'package.json')).dependencies).toEqual({ '@playwright/test': '1.61.1' })
  expect(JSON.parse(file(random, 'package.json')).dependencies).toEqual({
    '@playwright/test': '1.61.1',
    '@faker-js/faker': '10.5.0',
  })
  const lock = JSON.parse(file(random, 'package-lock.json'))
  expect(lock.packages[''].dependencies).toEqual({ '@playwright/test': '1.61.1', '@faker-js/faker': '10.5.0' })
  expect(lock.packages['node_modules/@faker-js/faker'].version).toBe('10.5.0')
  expect(Object.keys(lock.packages).sort()).toEqual(
    [...Object.keys(JSON.parse(file(plain, 'package-lock.json')).packages), 'node_modules/@faker-js/faker'].sort(),
  )
  expect(file(random, 'actions.cjs')).not.toMatch(/cucumber|CustomWorld|console\.log|node:fs/)
  for (const [id, inputs] of [
    ['browser.random.data.generate.random.password.and.save.in.variable', { variableName: '../invalid' }],
    [randomIds[0], { variableName: 'secret' }],
    ['browser.downloads.save.download.to.path', { downloadVariable: 'item', targetPath: '../outside.txt' }],
    ['browser.forms.upload.file', { elementName: '#field', filePath: '/tmp/secret.txt' }],
    [
      'browser.structured.operations.run.structured.page.operation',
      { operation: 'eval', argumentsJson: '[]', optionsJson: '{}' },
    ],
    ['browser.browser.assertion.assert.full.url', { expected: 'https://user:secret@external.invalid/' }],
    ['browser.browser.assertion.assert.full.url', { expected: 'https://external.invalid/?token=secret' }],
  ] as Action[])
    expect(() => preparePlaywrightArtifact({ cases: [scenario('bad', [open, [id, inputs]])] })).toThrow()
})

describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical random, diagnostics, accessibility and popup qualification',
  () => {
    it('passes benign native workflow; distinguishes actual failed browser observations and refuses popup object as string', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-parity-'))
      const server = createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        if (req.url === '/child') {
          res.end('<!doctype html><p id="child">Popup</p>')
          return
        }
        if (req.url === '/failed') {
          res.statusCode = 500
          res.end('fixture failure')
          return
        }
        if (req.url === '/favicon.ico') {
          res.statusCode = 204
          res.end()
          return
        }
        const script =
          req.url === '/console'
            ? "console.error('synthetic private message');"
            : req.url === '/network'
              ? "fetch('/failed');"
              : ''
        res.end(`<!doctype html><title>Native parity</title><label for="field">Input</label>
      <input id="field" oninput="document.getElementById('echo').textContent=this.value; document.getElementById('validity').textContent=this.value.trim()?'valid':'empty'">
      <p id="echo"></p><p id="validity"></p><p id="main">Main</p><button id="unnamed"></button>
      <button id="popup" onclick="setTimeout(()=>window.open('/child','_blank'),1200)">Popup</button>
      <script>${script}</script>`)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error('Missing address')
        const cases = [
          scenario('good', [
            ...goodActions,
            ['browser.browser.assertion.assert.full.url', { expected: 'http://127.0.0.1:' + addr.port + '/child' }],
          ]),
          scenario('wrong-full-url', [
            open,
            ['browser.browser.assertion.assert.full.url', { expected: 'http://127.0.0.1:' + addr.port + '/wrong' }],
          ]),
          scenario('console', [['browser.navigation.goto', { url: '/console' }], consoleCheck]),
          scenario('network', [['browser.navigation.goto', { url: '/network' }], networkCheck]),
          scenario('accessible-failure', [open, ['browser.assertions.accessible', { target: '#unnamed' }]]),
          scenario('popup-typed', [
            open,
            click,
            waitPopup,
            ['browser.input.fill.input.with.stored.value', { fieldName: '#field', variableName: 'openedPage' }],
          ]),
        ]
        const artifact = preparePlaywrightArtifact({ cases })
        for (const f of artifact.files) {
          const p = path.join(root, f.path)
          await mkdir(path.dirname(p), { recursive: true })
          await writeFile(p, f.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 60000 })
        const execution = await exec(
          process.execPath,
          [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test'],
          {
            cwd: root,
            timeout: 90000,
            env: { ...process.env, APPRAISE_ALLOW_CHANGES: 'true', APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port },
          },
        ).then(
          result => ({ code: 0, ...result }),
          error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
        )
        expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(1)
        const reportText = await readFile(path.join(root, 'test-results/report.json'), 'utf8')
        const projected = parsePlaywrightNativeResult({
          reportText,
          exitCode: 1,
          expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
        })
        expect(projected.cases.map(c => c.status)).toEqual(['passed', 'failed', 'failed', 'failed', 'failed', 'error'])
        expect(projected.cases[0].steps.every(s => s.status === 'passed')).toBe(true)
        const diagnostics = projected.cases[0].steps.flatMap(s => (s.diagnostic ? [s.diagnostic] : []))
        expect(diagnostics).toHaveLength(8)
        expect(diagnostics.at(-1)).toEqual({ type: 'popup', value: '[REDACTED]' })
        expect(
          diagnostics.slice(0, 7).every(d => d.type === 'synthetic' && d.value.length > 0 && d.value !== '[REDACTED]'),
        ).toBe(true)

        expect(projected.cases.slice(1).every(c => c.steps.slice(0, -1).every(s => s.status === 'passed'))).toBe(true)
        expect(reportText).not.toContain('synthetic private message')
        for (const f of artifact.files) expect(await readFile(path.join(root, f.path), 'utf8')).toBe(f.source)
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
