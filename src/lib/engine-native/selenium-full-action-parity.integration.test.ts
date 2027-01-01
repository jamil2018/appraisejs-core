import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact, seleniumSupportedOperationIds } from './selenium'
import { parseSeleniumNativeArtifactEvidence, parseSeleniumNativeResult } from './selenium-result'
import stock from '../../../packages/cucumber-runtime/src/operations/definitions.json'
import { seleniumStructuredLocatorMethods, seleniumStructuredPageMethods } from './selenium-structured'
const exec = promisify(execFile)
const action = { id: 'action', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) }
type Inputs = Record<string, string | number | boolean | string[]>
const s = (stepId: string, operationId: string, inputs: Inputs = {}) => ({
  stepId,
  operationId,
  inputs,
  action,
  version: '1' as const,
})
const c = (caseId: string, steps: ReturnType<typeof s>[]) => ({
  caseId,
  scenarioRevisionId: 'review-' + caseId,
  title: caseId,
  steps,
})
const open = (url = '/') => s('open', 'browser.navigation.goto', { url })
const loc = (stepId: string, operation: string, elementName: string, args: unknown[] = [], opts: object = {}) =>
  s(stepId, 'browser.structured.operations.run.structured.locator.operation', {
    operation,
    elementName,
    argumentsJson: JSON.stringify(args),
    optionsJson: JSON.stringify(opts),
  })
const page = (stepId: string, operation: string, args: unknown[] = [], opts: object = {}) =>
  s(stepId, 'browser.structured.operations.run.structured.page.operation', {
    operation,
    argumentsJson: JSON.stringify(args),
    optionsJson: JSON.stringify(opts),
  })
const assertion = (id: string, target: string, text: string) => s(id, 'browser.assertions.text', { target, text })
const sha = (bytes: Buffer | string) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const fixtures = [
  {
    name: 'reviewed.txt',
    sha256: sha('reviewed fixture bytes'),
    base64: Buffer.from('reviewed fixture bytes').toString('base64'),
  },
]
const secondFixture = {
  name: 'second.txt',
  sha256: sha('second review'),
  base64: Buffer.from('second review').toString('base64'),
}
const secondRef = 'fixture:' + secondFixture.name + ':' + secondFixture.sha256
const ref = 'fixture:' + fixtures[0].name + ':' + fixtures[0].sha256
const prepare = (steps: ReturnType<typeof s>[], binding = fixtures) =>
  prepareSeleniumArtifact({ changesData: true, cases: [c('reviewed', [open(), ...steps])], fixtures: binding })
it('covers exact stock inventory, fixed direct methods and rejects malformed path, unsafe methods, unsupported options and bad fixture hashes', async () => {
  expect([...seleniumSupportedOperationIds].sort()).toEqual(stock.map(x => x.id).sort())
  const artifact = prepare([
    s('upload', 'browser.forms.upload.file', { filePath: ref, elementName: '#upload' }),
    loc('direct', 'fill', '#input', [{ $stored: 'name' }]),
    loc('fixture', 'setInputFiles', '#upload', [ref]),
    page('route', 'goto', ['/next']),
  ])
  const spec = artifact.files.find(f => f.path.startsWith('tests/'))!.source
  expect(spec).toContain('actions.structuredFill(context')
  expect(spec).toContain('actions.structuredSetInputFiles(context')
  expect(spec).toContain('actions.structuredGoto(context')
  expect(spec).not.toMatch(/argumentsJson|optionsJson|runStructured|actions\[.*operation/)
  expect(JSON.parse(artifact.files.find(f => f.path === 'native-fixtures.json')!.source)).toEqual(fixtures)
  for (const invalid of [
    s('path', 'browser.forms.upload.file', { filePath: '/tmp/private.txt', elementName: '#upload' }),
    s('path', 'browser.forms.upload.file', {
      filePath: 'fixture:../x:sha256:' + 'a'.repeat(64),
      elementName: '#upload',
    }),
    s('path', 'browser.forms.upload.file', {
      filePath: 'fixture:CON.txt:sha256:' + 'a'.repeat(64),
      elementName: '#upload',
    }),
    s('save', 'browser.downloads.save.download.to.path', {
      targetPath: 'artifact:../private.txt',
      downloadVariable: 'download',
    }),
    loc('unsupported', 'evaluate', '#input', ['x']),
    loc('unsupported', 'click', '#input', [], { unknown: true }),
    loc('unsupported', 'setInputFiles', '#upload', ['/tmp/private']),
    page('unsafe', 'goto', ['//example.invalid']),
    page('unsafe', 'waitForLoadState', ['invalid-state']),
    loc('unsafe', 'fill', '#input', [{ $stored: '' }]),
  ])
    expect(() => prepare([invalid], [])).toThrow()
  expect(() =>
    prepare([s('fixture', 'browser.forms.upload.file', { filePath: ref, elementName: '#upload' })], []),
  ).toThrow(/binding/)
  expect(() =>
    prepare(
      [s('fixture', 'browser.forms.upload.file', { filePath: ref, elementName: '#upload' })],
      [{ ...fixtures[0], base64: 'YQ==' }],
    ),
  ).toThrow(/binding/)
  expect(() =>
    prepare(
      [s('fixture', 'browser.forms.upload.file', { filePath: ref, elementName: '#upload' })],
      [fixtures[0], { ...fixtures[0], name: 'REVIEWED.TXT' }],
    ),
  ).toThrow(/duplicate/)
  expect(() =>
    prepare(
      [
        s('gen', 'browser.random.data.generate.random.password.and.save.in.variable', { variableName: 'pw' }),
        page('screenshot', 'screenshot'),
      ],
      [],
    ),
  ).toThrow(/cannot mix/)
  const root = await mkdtemp(path.join(tmpdir(), 'selenium-full-parity-syntax-'))
  try {
    for (const f of artifact.files.filter(f => f.path.endsWith('.cjs'))) {
      const out = path.join(root, f.path)
      await mkdir(path.dirname(out), { recursive: true })
      await writeFile(out, f.source)
      await exec(process.execPath, ['--check', out])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
const capturedPasswords: string[] = []
const fixtureHtml = (
  changed: boolean,
) => String.raw`<!doctype html><title>Fixture</title><style>body{margin:0;padding:10px;}button,input,select,span{margin:4px;}#wrapper{position:relative;width:130px;height:50px}#covered,#overlay{position:absolute;inset:0;}#overlay{background:#bbb;}#tap{touch-action:none;}#far{margin-top:1100px;}</style>
<div id="wrapper"><button id="covered" onclick="signal('target')">Covered</button><button id="overlay" onclick="signal('overlay')">Overlay</button></div>
<div id="signal"></div><button id="click" onclick="signal(event.shiftKey?'shift click':'click')" ondblclick="signal('double')">Click</button>
<button id="hover" onmouseenter="signal('hover')">Hover</button><button id="tap" onpointerup="if(event.isTrusted)signal(event.pointerType)" ontouchend="if(event.isTrusted)signal('touch')">Tap</button><button id="event">Event</button>
<input type="checkbox" id="check"><input id="input" onselect="signal('selected')"><input type="password" id="password">
<span id="source">stored ordinary text</span><select id="select"><option value="a">A</option><option value="b">B</option></select>
<a href="/download" id="download">Download</a><input id="upload" type="file" multiple><p id="file"></p>
<button id="popup" onclick="setTimeout(()=>window.open('/popup','_blank'),1500)">Popup</button>
<div id="echo"></div><div id="pw-status"></div><div id="far">Far</div>
<p id="truth">${changed ? 'changed' : 'expected'}</p>
<script>
function signal(value){document.getElementById('signal').textContent=value}
document.getElementById('event').addEventListener('appraise-event',e=>signal(e.bubbles?'event-bubbled':'event'))
document.getElementById('upload').onchange=async e=>document.getElementById('file').textContent=(await Promise.all(Array.from(e.target.files,f=>f.text()))).join('|')||'empty'
let timeout;document.getElementById('password').oninput=e=>{
 const value=e.target.value;document.getElementById('echo').textContent=value;
 clearTimeout(timeout);timeout=setTimeout(async()=>{await fetch('/capture',{method:'POST',body:value});document.getElementById('pw-status').textContent=value.length>20?'generated':'invalid'},200)
}
</script>`
const server = createServer((req, res) => {
  if (req.url === '/capture') {
    let body = ''
    req.on('data', b => (body += b))
    req.on('end', () => {
      capturedPasswords.push(body)
      res.end('ok')
    })
    return
  }
  if (req.url === '/slow') {
    setTimeout(() => res.end('network ready'), 900)
    return
  }
  if (req.url === '/held') {
    setTimeout(() => res.end('late'), 1800)
    return
  }
  if (req.url === '/network-idle' || req.url === '/network-long') {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      '<title>Idle fixture</title><div id="network">pending</div><script>fetch("' +
        (req.url === '/network-idle' ? '/slow' : '/held') +
        '").then(r=>r.text()).then(text=>document.getElementById("network").textContent=text)</script>',
    )
    return
  }
  if (req.url === '/download') {
    res
      .writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="original.txt"',
      })
      .end('download bytes')
    return
  }
  res.setHeader('Content-Type', 'text/html')
  if (req.url === '/touch') {
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Native touch</title><style>#tap{position:absolute;left:50px;top:50px;width:160px;height:80px;touch-action:none;}#trace{position:absolute;top:160px}</style><button id="tap">Tap</button><div id="trace">no-event</div><script>for(const name of ["pointerdown","pointerup","touchstart","touchend","pointercancel","mousedown","mouseup","click"]){document.addEventListener(name,e=>{const t=document.getElementById("trace");t.textContent+="|"+name+":"+String(e.pointerType||"-")+":"+e.target.id+":"+e.isTrusted})}</script>',
    )
    return
  }
  if (req.url === '/popup') {
    res.end('<title>Future popup</title>')
    return
  }
  if (req.url === '/next') {
    res.end('<title>Next</title><h1>Next</h1>')
    return
  }
  res.end(fixtureHtml(req.url === '/changed'))
})
const browserAvailable = Boolean(process.env.CHROME_BIN && process.env.CHROMEDRIVER_PATH)
it.skipIf(!browserAvailable)(
  'runs all newly mapped file/diagnostic/popup/force and all structured method IDs in actual Chrome twice using identical retained sources',
  async () => {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('no fixture')
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-full-action-parity-'))
    const ordinary = [
      open(),
      s('full-url', 'browser.browser.assertion.assert.full.url', { expected: 'http://127.0.0.1:' + addr.port + '/' }),
      s('contains-url', 'browser.browser.assertion.assert.url.contains', { expected: '127.0.0.1' }),
      s('fill-plain', 'browser.forms.fill', { target: '#input', value: 'plain' }),
      s('clear', 'browser.input.clear', { elementName: '#input' }),
      s('cleared', 'browser.assertions.value', { target: '#input', value: '' }),
      s('reload', 'browser.navigation.reload'),
      s('managed-go', 'browser.navigation.goto', { url: '/next' }),
      s('managed-back', 'browser.navigation.go.back'),
      s('managed-back-title', 'browser.browser.assertion.assert.page.title', { expected: 'Fixture' }),
      s('managed-forward', 'browser.browser.state.go.forward'),
      s('managed-forward-title', 'browser.browser.assertion.assert.page.title', { expected: 'Next' }),
      s('return', 'browser.navigation.goto', { url: '/' }),
      s('wait', 'browser.waits.duration', { duration: 0.01 }),
      s('force', 'browser.pointer.force.click.element', { elementName: '#covered' }),
      assertion('overlay-received', '#signal', 'overlay'),
      s('store', 'browser.store.store.element.text', { elementName: '#source', variableName: 'text' }),
      s('log', 'browser.data.diagnostics.log.stored.variable', { variableName: 'text' }),
      s('random', 'browser.random.data.generate.random.email.and.save.in.variable', { variableName: 'random' }),
      s('log-random', 'browser.data.diagnostics.log.stored.variable', { variableName: 'random' }),
      s('fixture', 'browser.forms.upload.file', { filePath: ref, elementName: '#upload' }),
      s('verify-upload', 'browser.synchronization.wait.for.element.text', {
        elementName: '#file',
        expectedText: 'reviewed fixture bytes',
      }),
      s('download', 'browser.downloads.click.and.store.download', {
        elementName: '#download',
        variableName: 'download',
      }),
      s('saved', 'browser.downloads.save.download.to.path', {
        downloadVariable: 'download',
        targetPath: 'artifact:renamed.txt',
      }),
      s('log-download', 'browser.data.diagnostics.log.stored.variable', { variableName: 'download' }),
      s('screenshot', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'shot' }),
      s('log-screenshot', 'browser.data.diagnostics.log.stored.variable', { variableName: 'shot' }),
      s('download-path', 'browser.downloads.click.and.wait.for.download', {
        elementName: '#download',
        filenameVariable: 'filename',
        pathVariable: 'path',
      }),
      s('log-path', 'browser.data.diagnostics.log.stored.variable', { variableName: 'path' }),
      assertion('truth', '#truth', 'expected'),
    ]
    const structured = [
      open(),
      s('store', 'browser.store.store.element.text', { elementName: '#source', variableName: 'ordinary' }),
      loc('focus', 'focus', '#input'),
      s('is-focused', 'browser.element.state.assertion.assert.element.focused', {
        elementName: '#input',
        expected: true,
      }),
      loc('blur', 'blur', '#input'),
      s('not-focused', 'browser.element.state.assertion.assert.element.focused', {
        elementName: '#input',
        expected: false,
      }),
      loc('check', 'check', '#check'),
      s('checked', 'browser.assertions.checked', { target: '#check', checked: true }),
      loc('uncheck', 'uncheck', '#check'),
      s('unchecked', 'browser.assertions.checked', { target: '#check', checked: false }),
      loc('click', 'click', '#click', [], { modifiers: ['Shift'], delay: 20 }),
      assertion('shift-click', '#signal', 'shift click'),
      loc('double', 'dblclick', '#click'),
      assertion('double-verified', '#signal', 'double'),
      loc('dispatch', 'dispatchEvent', '#event', ['appraise-event', { bubbles: true }]),
      assertion('event-verified', '#signal', 'event-bubbled'),
      loc('fill', 'fill', '#input', [{ $stored: 'ordinary' }]),
      s('value', 'browser.assertions.value', { target: '#input', value: 'stored ordinary text' }),
      loc('press', 'press', '#input', ['End']),
      loc('sequence', 'pressSequentially', '#input', ['X'], { delay: 1 }),
      s('typed', 'browser.assertions.value', { target: '#input', value: 'stored ordinary textX' }),
      loc('select-text', 'selectText', '#input'),
      s('selection', 'browser.synchronization.wait.for.element.text', {
        elementName: '#signal',
        expectedText: 'selected',
      }),
      loc('hover', 'hover', '#hover'),
      assertion('hovered', '#signal', 'hover'),
      loc('select', 'selectOption', '#select', [{ value: 'b' }]),
      s('selected-option', 'browser.assertions.value', { target: '#select', value: 'b' }),
      loc('set-file', 'setInputFiles', '#upload', [[ref, secondRef]]),
      s('loaded', 'browser.synchronization.wait.for.element.text', {
        elementName: '#file',
        expectedText: 'reviewed fixture bytes|second review',
      }),
      loc('clear-file', 'setInputFiles', '#upload', [[]]),
      s('file-cleared', 'browser.synchronization.wait.for.element.text', {
        elementName: '#file',
        expectedText: 'empty',
      }),
      loc('element-shot', 'screenshot', '#click'),
      loc('scroll', 'scrollIntoViewIfNeeded', '#far'),
      page('viewport', 'setViewportSize', [{ width: 900, height: 650 }]),
      page('page-shot', 'screenshot', [], { fullPage: true }),
      page('goto', 'goto', ['/next']),
      s('next-title', 'browser.browser.assertion.assert.page.title', { expected: 'Next' }),
      page('back', 'goBack'),
      page('url', 'waitForURL', ['/']),
      s('back-title', 'browser.browser.assertion.assert.page.title', { expected: 'Fixture' }),
      page('forward', 'goForward'),
      page('state', 'waitForLoadState', ['domcontentloaded']),
      page('reload', 'reload'),
      page('timeout', 'waitForTimeout', [20]),
      s('final-title', 'browser.browser.assertion.assert.page.title', { expected: 'Next' }),
    ]
    const touch = [
      open('/touch'),
      loc('tap', 'tap', '#tap'),
      s('touch-settle', 'browser.waits.duration', { duration: 0.15 }),
      assertion('trusted-touch', '#trace', 'pointerup:touch:tap:true'),
    ]
    expect(
      new Set(
        [...structured, ...touch]
          .filter(x => x.operationId.endsWith('structured.locator.operation'))
          .map(x => x.inputs.operation),
      ),
    ).toEqual(new Set(seleniumStructuredLocatorMethods))
    expect(
      new Set(structured.filter(x => x.operationId.endsWith('structured.page.operation')).map(x => x.inputs.operation)),
    ).toEqual(new Set(seleniumStructuredPageMethods))
    const popup = [
      open(),
      s('trigger', 'browser.mouse.click', { target: '#popup' }),
      s('popup', 'browser.synchronization.wait.for.popup', { variableName: 'opened' }),
      s('log', 'browser.data.diagnostics.log.stored.variable', { variableName: 'opened' }),
      s('switch', 'browser.tabs.frames.dialogs.switch.browser.tab', { index: 1 }),
      s('title', 'browser.browser.assertion.assert.page.title', { expected: 'Future popup' }),
    ]
    const cases = [
      c('file', ordinary),
      c('structured', structured),
      c('touch', touch),
      c('popup', popup),
      c('negative', [
        open(),
        s('download', 'browser.downloads.click.and.store.download', {
          elementName: '#download',
          variableName: 'download',
        }),
        s('save', 'browser.downloads.save.download.to.path', {
          downloadVariable: 'download',
          targetPath: 'artifact:renamed.txt',
        }),
        s('duplicate', 'browser.downloads.save.download.to.path', {
          downloadVariable: 'download',
          targetPath: 'artifact:RENAMED.TXT',
        }),
      ]),
      c('changed', [open('/changed'), assertion('wrong', '#truth', 'expected')]),
      c('idle', [
        open('/network-idle'),
        s('stock-idle', 'browser.synchronization.wait.for.load.state', { state: 'networkidle' }),
        assertion('settled', '#network', 'network ready'),
        page('goto-idle', 'goto', ['/network-idle'], { waitUntil: 'networkidle' }),
        assertion('second-settled', '#network', 'network ready'),
        page('structured-idle', 'waitForLoadState', ['networkidle']),
      ]),
      c('idle-timeout', [
        open('/network-long'),
        page('held-idle', 'waitForLoadState', ['networkidle'], { timeout: 600 }),
      ]),
    ]
    const artifact = prepareSeleniumArtifact({ changesData: true, cases, fixtures: [...fixtures, secondFixture] })
    try {
      const runCases = cases.map(x => ({ caseId: x.caseId, stepIds: x.steps.map(step => step.stepId) }))
      const expectedDiagnosticSteps = cases.flatMap(c =>
        c.steps
          .filter(s => s.operationId === 'browser.data.diagnostics.log.stored.variable')
          .map(s => ({ caseId: c.caseId, stepId: s.stepId })),
      )
      for (const label of ['first', 'exported']) {
        const cwd = path.join(root, label)
        await mkdir(cwd)
        for (const file of artifact.files) {
          const out = path.join(cwd, file.path)
          await mkdir(path.dirname(out), { recursive: true })
          await writeFile(out, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const outcomes = []
        const failures: string[] = []
        for (const expected of runCases) {
          const file = 'tests/' + createHash('sha256').update(expected.caseId).digest('hex') + '.test.cjs'
          const args = artifact.entrypoint.slice(1).filter(arg => !arg.startsWith('tests/') || arg === file)
          const result = await exec(process.execPath, args, {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_NATIVE_POLICY: ['file', 'negative'].includes(expected.caseId) ? '1' : '',
              APPRAISE_NATIVE_ALLOW_MUTATIONS: '',
            },
            timeout: 60000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ ...r, code: 0 }),
            err => ({ code: err.code, stdout: String(err.stdout), stderr: String(err.stderr) }),
          )
          if (!result.stdout.trim()) {
            failures.push(
              'Native case had no terminal report: ' +
                expected.caseId +
                ' / ' +
                result.code +
                ' / ' +
                result.stderr.slice(0, 500),
            )
            outcomes.push([expected.caseId, 'no-terminal'])
            continue
          }
          const parsed = parseSeleniumNativeResult({
            reportText: result.stdout,
            exitCode: result.code,
            expectedCases: [expected],
            expectedDiagnosticSteps: expectedDiagnosticSteps.filter(item => item.caseId === expected.caseId),
          })
          const row = parsed.cases[0]
          outcomes.push([row.caseId, row.status])
          const wanted: Record<string, string> = {
            file: 'passed',
            structured: 'passed',
            touch: 'passed',
            popup: 'passed',
            negative: 'error',
            changed: 'failed',
            idle: 'passed',
            'idle-timeout': 'error',
          }
          if (row.status !== wanted[expected.caseId]) {
            failures.push(expected.caseId + ' ' + result.stdout + '\n' + result.stderr)
            continue
          }
          if (expected.caseId === 'file') {
            expect(row.steps.find(x => x.stepId === 'log')?.diagnostic).toEqual({ type: 'string', value: '[REDACTED]' })
            expect(row.steps.find(x => x.stepId === 'log-random')?.diagnostic).toEqual({
              type: 'synthetic',
              value: expect.stringMatching(/@/),
            })
            expect(row.steps.find(x => x.stepId === 'log-download')?.diagnostic).toEqual({
              type: 'download',
              value: '[REDACTED]',
            })
            expect(row.steps.find(x => x.stepId === 'log-screenshot')?.diagnostic).toEqual({
              type: 'screenshot',
              value: '[REDACTED]',
            })
            expect(row.steps.find(x => x.stepId === 'log-path')?.diagnostic).toEqual({
              type: 'artifactPath',
              value: '[REDACTED]',
            })
            const evidence = parseSeleniumNativeArtifactEvidence({
              reportText: result.stdout,
              exitCode: result.code,
              expectedCases: [expected],
            })
            const saved = evidence[0].artifacts.find(item => item.stepId === 'saved')
            expect(saved?.fileName).toBe('renamed.txt')
            expect(await readFile(path.join(cwd, saved!.relativePath), 'utf8')).toBe('download bytes')
          }
          if (expected.caseId === 'popup')
            expect(row.steps.find(x => x.stepId === 'log')?.diagnostic).toEqual({ type: 'popup', value: '[REDACTED]' })
        }
        expect(failures, failures.join('\n')).toEqual([])
        expect(outcomes).toEqual([
          ['file', 'passed'],
          ['structured', 'passed'],
          ['touch', 'passed'],
          ['popup', 'passed'],
          ['negative', 'error'],
          ['changed', 'failed'],
          ['idle', 'passed'],
          ['idle-timeout', 'error'],
        ])
        expect((await readdir(cwd)).some(n => n.startsWith('native-fixtures-'))).toBe(false)
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
it.skipIf(!browserAvailable)(
  'generates an actual password, fills only a password field, redacts diagnostics and an actual failing native value assertion',
  async () => {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('no fixture')
    capturedPasswords.length = 0
    const steps = [
      open(),
      s('generate', 'browser.random.data.generate.random.password.and.save.in.variable', { variableName: 'pw' }),
      s('log', 'browser.data.diagnostics.log.stored.variable', { variableName: 'pw' }),
      s('fill', 'browser.input.fill.input.with.stored.value', { fieldName: '#password', variableName: 'pw' }),
      s('observe', 'browser.synchronization.wait.for.element.text', {
        elementName: '#pw-status',
        expectedText: 'generated',
      }),
    ]
    const cases = [
      c('secret-good', steps),
      c('secret-fail', [...steps, s('mismatch', 'browser.assertions.value', { target: '#password', value: 'wrong' })]),
      c('wrong-target', [
        open(),
        s('generate', 'browser.random.data.generate.random.password.and.save.in.variable', { variableName: 'pw' }),
        s('bad-field', 'browser.input.fill.input.with.stored.value', { fieldName: '#input', variableName: 'pw' }),
      ]),
      c('echo-taint', [
        ...steps,
        s('capture-echo', 'browser.store.store.element.text', { elementName: '#echo', variableName: 'ordinary' }),
      ]),
      c('wrong-use', [
        open(),
        s('generate', 'browser.random.data.generate.random.password.and.save.in.variable', { variableName: 'pw' }),
        s('bad-use', 'browser.browser.state.set.storage.from.variable', { key: 'pw', variableName: 'pw' }),
      ]),
    ]
    const artifact = prepareSeleniumArtifact({ changesData: true, cases })
    const cwd = await mkdtemp(path.join(tmpdir(), 'selenium-generated-password-'))
    try {
      for (const file of artifact.files) {
        const out = path.join(cwd, file.path)
        await mkdir(path.dirname(out), { recursive: true })
        await writeFile(out, file.source)
      }
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
      const result = await exec(process.execPath, artifact.entrypoint.slice(1), {
        cwd,
        env: {
          ...process.env,
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
          APPRAISE_ALLOW_CHANGES: 'true',
          APPRAISE_NATIVE_POLICY: '',
        },
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
      }).then(
        r => ({ ...r, code: 0 }),
        err => ({ code: err.code, stdout: String(err.stdout), stderr: String(err.stderr) }),
      )
      const parsed = parseSeleniumNativeResult({
        reportText: result.stdout,
        exitCode: result.code,
        expectedCases: cases.map(x => ({ caseId: x.caseId, stepIds: x.steps.map(s => s.stepId) })),
      })
      // The fixture independently captured two actual generated values, which are never printed.
      expect(capturedPasswords.length).toBe(3)
      expect(new Set(capturedPasswords).size).toBe(3)
      for (const password of capturedPasswords) {
        expect(password.length > 20).toBe(true)
        expect(
          result.stdout.includes(password) ||
            result.stderr.includes(password) ||
            artifact.files.some(f => f.source.includes(password)),
        ).toBe(false)
      }
      expect(parsed.cases.map(x => [x.caseId, x.status])).toEqual([
        ['secret-good', 'passed'],
        ['secret-fail', 'failed'],
        ['wrong-target', 'error'],
        ['echo-taint', 'error'],
        ['wrong-use', 'error'],
      ])
      expect(parsed.cases[0].steps[2].diagnostic).toEqual({ type: 'sensitive', value: '[REDACTED]' })
      expect(parsed.cases[1].steps.at(-1)?.error).toBe('Secret-protected native action or runner error.')
    } finally {
      capturedPasswords.length = 0
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(cwd, { recursive: true, force: true })
    }
  },
  240000,
)
