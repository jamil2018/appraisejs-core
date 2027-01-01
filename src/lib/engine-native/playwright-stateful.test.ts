import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { nativePlaywrightOperationIds, preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { statefulPlaywrightFunctions } from './playwright-stateful'
import { parsePlaywrightNativeResult } from './playwright-result'

const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
const open: Action = ['browser.navigation.goto', { url: '/start' }]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Native stateful Actions',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
const actions: Action[] = [
  open,
  ['browser.store.store.element.text', { elementName: '#seed', variableName: 'copy' }],
  ['browser.data.diagnostics.log.stored.variable', { variableName: 'copy' }],
  ['browser.input.fill.input.with.stored.value', { fieldName: '#destination', variableName: 'copy' }],
  ['browser.assertions.value', { target: '#destination', value: 'Ada' }],
  ['browser.store.store.text.input.text', { elementName: '#source', variableName: 'nameValue' }],
  ['browser.input.fill.input.with.stored.value', { fieldName: '#destination', variableName: 'nameValue' }],
  ['browser.assertions.value', { target: '#destination', value: 'Grace' }],
  ['browser.store.store.textarea.text', { elementName: '#notes', variableName: 'notesValue' }],
  [
    'browser.text.assertion.assert.element.contains.stored.variable.text',
    { elementName: '#echo', variableName: 'notesValue' },
  ],
  [
    'browser.data.diagnostics.store.element.attribute',
    { elementName: '#seed', attribute: 'data-ref', variableName: 'refValue' },
  ],
  ['browser.browser.state.set.storage.from.variable', { key: 'draft', variableName: 'refValue' }],
  ['browser.browser.assertion.assert.local.storage.value', { key: 'draft', expected: 'REF-7' }],
  ['browser.data.diagnostics.store.page.title', { variableName: 'titleValue' }],
  [
    'browser.text.assertion.assert.element.contains.stored.variable.text',
    { elementName: '#title-text', variableName: 'titleValue' },
  ],
  ['browser.data.diagnostics.store.current.url', { variableName: 'startUrl' }],
  ['browser.navigation.goto', { url: '/other' }],
  ['browser.browser.state.navigate.to.stored.url', { variableName: 'startUrl' }],
  ['browser.browser.assertion.assert.url.contains', { expected: '/start' }],
  ['browser.tabs.frames.dialogs.accept.next.dialog', {}],
  ['browser.mouse.click', { target: '#confirm' }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#dialog-status', elementText: 'accepted', shouldEqual: true },
  ],
  ['browser.tabs.frames.dialogs.dismiss.next.dialog', {}],
  ['browser.mouse.click', { target: '#confirm' }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#dialog-status', elementText: 'dismissed', shouldEqual: true },
  ],
  ['browser.tabs.frames.dialogs.answer.next.prompt.dialog', { value: 'Ada' }],
  ['browser.mouse.click', { target: '#prompt' }],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#dialog-status', elementText: 'Ada', shouldEqual: true },
  ],
  ['browser.mouse.click', { target: '#delayed' }],
  ['browser.synchronization.wait.for.dialog', { variableName: 'message' }],
  [
    'browser.text.assertion.assert.element.contains.stored.variable.text',
    { elementName: '#note', variableName: 'message' },
  ],
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#shipping', elementText: 'Free', shouldEqual: true },
  ],
]
describe('native stateful preparation and receipt consistency', () => {
  it('emits every stateful stock action with per-case state, no dynamic/raw data output, and rejects sensitive/unadmitted operations', () => {
    const artifact = preparePlaywrightArtifact({ cases: [scenario('case-1', actions)] })
    expect(artifact).toEqual(preparePlaywrightArtifact({ cases: [scenario('case-1', actions)] }))
    const code = artifact.files.find(f => f.path === 'actions.cjs')!.source
    for (const def of Object.values(statefulPlaywrightFunctions).filter(d => d.name !== 'generateRandomPassword'))
      expect(code).toContain('async function ' + def.name)
    const spec = artifact.files.find(f => f.path.endsWith('.spec.cjs'))!.source
    expect(spec).toContain('const state = actions.createActionState(test.info().annotations)')
    expect(spec).toContain('await actions.finishActionState(state)')
    expect(spec).toContain('APPRAISE_ALLOW_CHANGES')
    expect(code).not.toMatch(/cucumber|CustomWorld|console\.log|node:fs/)
    expect(nativePlaywrightOperationIds).toHaveLength(127)
    for (const action of [
      ['browser.store.store.text.input.text', { elementName: '#password', variableName: 'saved' }],
      ['browser.data.diagnostics.log.stored.variable', { variableName: '../invalid' }],
      ['browser.forms.upload.file', { elementName: '#file', filePath: 'not-owned.txt' }],
      ['browser.browser.state.set.storage.from.variable', { key: 'token', variableName: 'saved' }],
      ['browser.random.data.generate.random.password.and.save.in.variable', { variableName: '../invalid' }],
    ] as Action[])
      expect(() => preparePlaywrightArtifact({ cases: [scenario('bad', [open, action])] })).toThrow()
  })
  it('rejects a passing report with missing/mismatched dialog receipt; marks a real unhandled intent error', () => {
    const mk = (success: boolean, handled: boolean) => {
      const annotations = [
        { type: 'appraise.caseId', description: 'case-1' },
        { type: 'appraise.dialogIntent', description: 'arm' },
        ...(handled ? [{ type: 'appraise.dialogHandled', description: 'arm' }] : []),
      ]
      return JSON.stringify({
        errors: [],
        suites: [
          {
            specs: [
              {
                title: 'case-1: fixture',
                tests: [
                  {
                    annotations,
                    expectedStatus: 'passed',
                    status: success ? 'expected' : 'unexpected',
                    results: [
                      {
                        status: success ? 'passed' : 'failed',
                        retry: 0,
                        duration: 2,
                        annotations,
                        errors: success ? [] : [{ message: 'No receipt' }],
                        steps: [
                          { title: 'open', duration: 1 },
                          { title: 'arm', duration: 1 },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      })
    }
    const expectedCases = [{ caseId: 'case-1', stepIds: ['open', 'arm'] }]
    expect(() => parsePlaywrightNativeResult({ reportText: mk(true, false), exitCode: 0, expectedCases })).toThrow(
      'incomplete',
    )
    expect(
      parsePlaywrightNativeResult({ reportText: mk(false, false), exitCode: 1, expectedCases }).cases[0].steps.map(
        s => s.status,
      ),
    ).toEqual(['passed', 'error'])
    expect(
      parsePlaywrightNativeResult({ reportText: mk(true, true), exitCode: 0, expectedCases }).cases[0].status,
    ).toBe('passed')
  })
})

function fixture(shipping: string) {
  return createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (req.url === '/other') {
      res.end('<!doctype html><title>Other</title>')
      return
    }
    res.end(`<!doctype html><title>Checkout</title><p id="title-text">Checkout</p>
      <p id="seed" data-ref="REF-7">Ada</p><input id="source" value="Grace"><input id="destination">
      <textarea id="notes">hello</textarea><p id="echo">hello world</p>
      <p id="dialog-status"></p><p id="note">note message</p>
      <button id="confirm" onclick="document.getElementById('dialog-status').textContent=confirm('Proceed?')?'accepted':'dismissed'">Confirm</button>
      <button id="prompt" onclick="document.getElementById('dialog-status').textContent=prompt('Name?')">Prompt</button>
      <button id="delayed" onclick="setTimeout(()=>alert('note message'),1200)">Delayed dialog</button>
      <p id="shipping">${shipping}</p>`)
  })
}
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical typed native store/dialog qualification',
  () => {
    it('executes correct/changed targets, native dialog receipts, and missing stored state/receipt errors', async () => {
      const good = fixture('Free'),
        bad = fixture('$10')
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-stateful-'))
      try {
        await Promise.all(
          [good, bad].map(
            s =>
              new Promise<void>((resolve, reject) => {
                s.once('error', reject)
                s.listen(0, '127.0.0.1', resolve)
              }),
          ),
        )
        const success = preparePlaywrightArtifact({ cases: [scenario('case-1', actions)] })
        const incomplete = preparePlaywrightArtifact({
          cases: [
            scenario('pending', [
              open,
              ['browser.store.store.element.text', { elementName: '#seed', variableName: 'copy' }],
              ['browser.tabs.frames.dialogs.accept.next.dialog', {}],
            ]),
            scenario('isolated', [
              open,
              ['browser.input.fill.input.with.stored.value', { fieldName: '#destination', variableName: 'copy' }],
            ]),
          ],
        })
        for (const [name, artifact, server, exitCode] of [
          ['good', success, good, 0],
          ['bad', success, bad, 1],
          ['incomplete', incomplete, good, 1],
        ] as const) {
          const cwd = path.join(root, name)
          for (const f of artifact.files) {
            const file = path.join(cwd, f.path)
            await mkdir(path.dirname(file), { recursive: true })
            await writeFile(file, f.source)
          }
          const addr = server.address()
          if (!addr || typeof addr === 'string') throw Error('Fixture address missing')
          const run = exec(process.execPath, [path.resolve('node_modules/@playwright/test/cli.js'), 'test'], {
            cwd,
            timeout: 90000,
            env: {
              ...process.env,
              NODE_PATH: path.resolve('node_modules'),
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
            },
          })
          const execution = await run.then(
            () => ({ code: 0, stdout: '', stderr: '' }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(exitCode)
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const expectedCases = [...new Set(artifact.stepMappings.map(m => m.caseId))].map(caseId => ({
            caseId,
            stepIds: artifact.stepMappings.filter(m => m.caseId === caseId).map(m => m.stepId),
          }))
          const projected = parsePlaywrightNativeResult({ reportText, exitCode, expectedCases })
          if (name === 'incomplete') {
            expect(projected.cases.map(c => c.status)).toEqual(['error', 'error'])
            expect(projected.cases[0].steps[2]).toMatchObject({
              status: 'error',
              error: 'No successful native dialog handling receipt.',
            })
            expect(projected.cases[1].steps[1].status).toBe('error')
          } else {
            const result = projected.cases[0]
            expect(result.status).toBe(exitCode === 0 ? 'passed' : 'failed')
            expect(result.steps[2].diagnostic).toEqual({ type: 'string', value: '[REDACTED]' })
            expect(result.steps.slice(0, -1).every(s => s.status === 'passed')).toBe(true)
            expect(result.steps.at(-1)?.status).toBe(exitCode === 0 ? 'passed' : 'failed')
            const report = JSON.parse(reportText)
            const annotations = report.suites[0].specs[0].tests[0].results[0].annotations as Array<{
              type: string
              description: string
            }>
            const dialogIds = (type: string) => annotations.filter(a => a.type === type).map(a => a.description)
            expect(dialogIds('appraise.dialogIntent')).toHaveLength(4)
            expect(dialogIds('appraise.dialogHandled')).toEqual(dialogIds('appraise.dialogIntent'))
          }
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
        }
      } finally {
        for (const s of [good, bad])
          if (s.listening)
            await new Promise<void>(resolve => {
              s.closeAllConnections()
              s.close(() => resolve())
            })
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
