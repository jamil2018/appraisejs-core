import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { statefulSeleniumOperations } from './selenium-stateful'
import { parseSeleniumNativeResult } from './selenium-result'

const exec = promisify(execFile)
const action = { id: 'a', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
type Input = string | number | boolean | string[]
const step = (operationId: string, inputs: Record<string, Input> = {}) => ({
  operationId,
  inputs,
  version: '1' as const,
  action,
})
const open = step('browser.navigation.navigate.to.environment.base.url')
const text = (target: string, value: string) =>
  step('browser.text.assertion.assert.element.equals.text', {
    elementName: target,
    shouldEqual: true,
    elementText: value,
  })
const value = (target: string, value: string) => step('browser.assertions.value', { target, value })
const click = (target: string) => step('browser.mouse.click', { target })
const attr = (elementName: string, attribute: string, expected: string) =>
  step('browser.element.property.assertion.assert.element.attribute', { elementName, attribute, expected })
const generated = ['address', 'email', 'first.name', 'full.name', 'last.name', 'phone', 'unique.text'].flatMap(
  (kind, index) => [
    step('browser.random.data.generate.random.' + kind + '.and.save.in.variable', {
      variableName: 'generated' + index,
    }),
    step('browser.input.fill.input.with.stored.value', { fieldName: '#generated', variableName: 'generated' + index }),
    step('browser.text.assertion.assert.element.contains.stored.variable.text', {
      elementName: '#generatedEcho',
      variableName: 'generated' + index,
    }),
  ],
)
const cases = [
  {
    caseId: 'generated-and-wheel',
    steps: [
      open,
      step('browser.pointer.scroll.page.by.offset', { x: 0, y: 450 }),
      step('browser.synchronization.wait.for.element.text', { elementName: '#scrollOut', expectedText: 'Scrolled' }),
      ...generated,
      text('#final', 'Correct'),
    ],
  },
  {
    caseId: 'keys',
    steps: [
      open,
      step('browser.keyboard.focus', { target: '#key' }),
      step('browser.element.state.assertion.assert.element.focused', { elementName: '#key', expected: true }),
      step('browser.keyboard.type.text.sequentially', { elementName: '#key', value: 'ab', delay: 20 }),
      value('#key', 'ab'),
      step('browser.keyboard.press.key.on.element', { elementName: '#key', key: 'Backspace' }),
      value('#key', 'a'),
      step('browser.keyboard.hold.keyboard.key.down', { key: 'Shift' }),
      step('browser.keyboard.press', { key: 'ArrowLeft' }),
      text('#modifier', 'held'),
      step('browser.keyboard.release.keyboard.key', { key: 'Shift' }),
      step('browser.keyboard.press', { key: 'ArrowRight' }),
      text('#modifier', 'released'),
      step('browser.pointer.blur.element', { elementName: '#key' }),
      step('browser.element.state.assertion.assert.element.focused', { elementName: '#key', expected: false }),
      step('browser.forms.fill.content.editable.element', { elementName: '#editable', value: 'New content' }),
      text('#editable', 'New content'),
      step('browser.forms.fill.date.input', { elementName: '#date', value: '2030-06-15' }),
      value('#date', '2030-06-15'),
      text('#final', 'Correct'),
    ],
  },
  {
    caseId: 'pointer',
    steps: [
      open,
      step('browser.pointer.click.page.coordinates', { x: 15, y: 15 }),
      text('#pointerOut', 'Page coordinate'),
      step('browser.pointer.click.element.coordinates', { elementName: '#coord', x: 10, y: 10 }),
      text('#pointerOut', 'Element coordinate'),
      step('browser.hover.hover', { elementName: '#hover' }),
      text('#pointerOut', 'Hovered'),
      step('browser.click.double.click', { elementName: '#dbl' }),
      text('#pointerOut', 'Double'),
      step('browser.click.right.click', { elementName: '#right' }),
      text('#pointerOut', 'Right'),
      step('browser.pointer.drag.element.to.element', { sourceName: '#drag', targetName: '#drop' }),
      text('#pointerOut', 'Dragged'),
      step('browser.pointer.scroll.element.into.view', { elementName: '#below' }),
      step('browser.assertions.visible', { target: '#below' }),
      text('#final', 'Correct'),
    ],
  },
  {
    caseId: 'values',
    steps: [
      open,
      step('browser.store.store.element.text', { elementName: '#source', variableName: 'seed' }),
      step('browser.text.assertion.assert.element.contains.stored.variable.text', {
        elementName: '#echo',
        variableName: 'seed',
      }),
      step('browser.input.fill.input.with.stored.value', { fieldName: '#copy', variableName: 'seed' }),
      value('#copy', 'Seed'),
      step('browser.store.store.text.input.text', { elementName: '#storedInput', variableName: 'input' }),
      step('browser.store.store.textarea.text', { elementName: '#storedArea', variableName: 'area' }),
      step('browser.data.diagnostics.store.element.attribute', {
        elementName: '#source',
        attribute: 'data-ref',
        variableName: 'ref',
      }),
      step('browser.data.diagnostics.store.page.title', { variableName: 'title' }),
      step('browser.data.diagnostics.store.current.url', { variableName: 'url' }),
      step('browser.browser.state.set.storage.from.variable', { key: 'input', variableName: 'input' }),
      step('browser.browser.assertion.assert.local.storage.value', { key: 'input', expected: 'FromInput' }),
      step('browser.browser.state.set.storage.from.variable', { key: 'area', variableName: 'area' }),
      step('browser.browser.assertion.assert.local.storage.value', { key: 'area', expected: 'Area' }),
      step('browser.browser.state.set.storage.from.variable', { key: 'ref', variableName: 'ref' }),
      step('browser.browser.assertion.assert.local.storage.value', { key: 'ref', expected: 'reference' }),
      step('browser.browser.state.set.storage.from.variable', { key: 'title', variableName: 'title' }),
      step('browser.browser.assertion.assert.local.storage.value', { key: 'title', expected: 'Native fixture' }),
      step('browser.browser.state.set.local.storage.value', { key: 'local', value: 'Local' }),
      step('browser.browser.assertion.assert.local.storage.value', { key: 'local', expected: 'Local' }),
      step('browser.browser.state.set.session.storage.value', { key: 'session', value: 'Session' }),
      step('browser.browser.assertion.assert.session.storage.value', { key: 'session', expected: 'Session' }),
      step('browser.browser.state.clear.web.storage'),
      step('browser.browser.assertion.assert.local.storage.value', { key: 'local', expected: '' }),
      step('browser.browser.assertion.assert.session.storage.value', { key: 'session', expected: '' }),
      step('browser.navigation.goto', { url: '/second' }),
      step('browser.navigation.assertion.assert.url.route.equals', { route: '/second' }),
      step('browser.browser.state.navigate.to.stored.url', { variableName: 'url' }),
      step('browser.navigation.assertion.assert.url.route.equals', { route: '/' }),
      text('#final', 'Correct'),
    ],
  },
  {
    caseId: 'events',
    steps: [
      open,
      step('browser.tabs.frames.dialogs.accept.next.dialog'),
      click('#confirm'),
      text('#dialogOut', 'true'),
      step('browser.tabs.frames.dialogs.dismiss.next.dialog'),
      click('#confirm'),
      text('#dialogOut', 'false'),
      step('browser.tabs.frames.dialogs.answer.next.prompt.dialog', { value: 'answer' }),
      click('#prompt'),
      text('#dialogOut', 'answer'),
      click('#laterDialog'),
      step('browser.synchronization.wait.for.dialog', { variableName: 'dialog' }),
      step('browser.text.assertion.assert.element.contains.stored.variable.text', {
        elementName: '#dialogLabel',
        variableName: 'dialog',
      }),
      click('#laterRequest'),
      step('browser.synchronization.wait.for.request', { urlPart: '/request' }),
      click('#laterResponse'),
      step('browser.synchronization.wait.for.response', { urlPart: '/response', status: 201 }),
      step('browser.synchronization.wait.for.element.text', { elementName: '#networkOut', expectedText: 'done' }),
      text('#final', 'Correct'),
    ],
  },
].map(c => ({
  ...c,
  scenarioRevisionId: 'revision-' + c.caseId,
  title: c.caseId,
  steps: c.steps.map((s, i) => ({ ...s, stepId: c.caseId + '-' + i })),
}))

const fixture = (good: boolean) => `<!doctype html><meta charset="utf-8"><title>Native fixture</title><style>
body{margin:0;font:16px sans-serif} #pageCoord{position:absolute;top:0;left:0;width:30px;height:30px;background:lightblue}
#controls{margin:40px} #pointerControls{display:flex;gap:12px;margin:20px}
#coord,#hover,#dbl,#right,#drag,#drop{width:70px;height:38px;background:lightblue;border:1px solid #333}
#below{margin-top:1400px;height:70px} input,textarea,button{margin:5px}
</style>
<div id="pageCoord" onclick="setPointer('Page coordinate')"></div>
<div id="controls">
<input id="key"><div id="modifier">initial</div>
<div id="editable" contenteditable="true">old</div><input id="date" type="date">
<div id="pointerControls">
<div id="coord" onclick="setPointer('Element coordinate')">Click</div>
<div id="hover" onmouseenter="setPointer('Hovered')">Hover</div>
<div id="dbl" ondblclick="setPointer('Double')">Double</div>
<div id="right" oncontextmenu="event.preventDefault();setPointer('Right')">Right</div>
<div id="drag" onpointerdown="dragging=true">Drag</div><div id="drop" onpointerup="if(dragging){setPointer('Dragged');dragging=false}">Drop</div>
</div><div id="pointerOut">initial</div>
<input id="generated" oninput="generatedEcho.textContent=this.value"><div id="generatedEcho"></div><div id="scrollOut">Initial</div><div id="source" data-ref="reference">Seed</div><div id="echo">The Seed is here</div><input id="copy"><input id="storedInput" value="FromInput"><textarea id="storedArea">Area</textarea>
<button id="confirm" onclick="dialogOut.textContent=String(confirm('Continue?'))">Confirm</button>
<button id="prompt" onclick="dialogOut.textContent=prompt('Answer?')">Prompt</button>
<button id="laterDialog" onclick="setTimeout(()=>alert('Later message'),850)">Dialog later</button>
<div id="dialogOut">initial</div><div id="dialogLabel">Later message</div>
<button id="laterRequest" onclick="setTimeout(()=>fetch('/request'),850)">Request later</button>
<button id="laterResponse" onclick="setTimeout(()=>fetch('/response').then(()=>networkOut.textContent='done'),850)">Response later</button>
<div id="networkOut">initial</div><div id="final">${good ? 'Correct' : 'Changed'}</div><div id="below">Below</div>
</div><script>
window.addEventListener('scroll',()=>document.getElementById('scrollOut').textContent='Scrolled');
let dragging=false;const setPointer=v=>document.getElementById('pointerOut').textContent=v;
document.getElementById('key').addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight')document.getElementById('modifier').textContent=event.shiftKey?'held':'released'});
</script>`

it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)(
  'physically exercises every stateful native operation on identical managed/export source, and fails changed fixtures',
  async () => {
    const exercised = new Set(cases.flatMap(c => c.steps.map(s => s.operationId)))
    expect(
      statefulSeleniumOperations
        .filter(op => !exercised.has(op[0]))
        .map(op => op[0])
        .sort(),
    ).toEqual([
      'browser.data.diagnostics.log.stored.variable',
      'browser.pointer.force.click.element',
      'browser.random.data.generate.random.password.and.save.in.variable',
      'browser.synchronization.wait.for.popup',
    ]) // These four have dedicated physical tests in selenium-full-action-parity.integration.test.ts.
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-stateful-'))
    let good = true
    let requests = 0,
      responses = 0
    const socketPath = path.join(root, 'lifecycle.sock')
    const lifecycleEvents: Array<{ type: string; id: string }> = []
    const socketServer = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let data = ''
      socket.on('data', chunk => {
        data += chunk
        if (!data.includes('\n')) return
        const event = JSON.parse(data.trim())
        lifecycleEvents.push(event)
        socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
      })
    })
    const server = createServer((request, response) => {
      if (request.url === '/request') {
        requests++
        response.end('request')
        return
      }
      if (request.url === '/response') {
        responses++
        response.writeHead(201).end('response')
        return
      }
      response.setHeader('Content-Type', 'text/html')
      response.end(fixture(good))
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      if (process.platform !== 'win32') await new Promise<void>(resolve => socketServer.listen(socketPath, resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No local fixture')
      const artifact = prepareSeleniumArtifact({ cases, changesData: true })
      const expectedCases = cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }))
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const target = path.join(cwd, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const managed = name === 'managed' && process.platform !== 'win32'
        const checkLifecycle = () => {
          expect(lifecycleEvents.map(event => event.type)).toEqual(
            managed ? cases.flatMap(() => ['launch', 'closed']) : [],
          )
          if (managed)
            for (let n = 0; n < lifecycleEvents.length; n += 2)
              expect(lifecycleEvents[n].id).toBe(lifecycleEvents[n + 1].id)
          lifecycleEvents.length = 0
        }
        const run = () =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_NATIVE_LIFECYCLE_SOCKET: managed ? socketPath : '',
            },
            timeout: 90000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        const parse = (run: { code: number; stdout: string }) =>
          parseSeleniumNativeResult({ exitCode: run.code, reportText: run.stdout, expectedCases })
        good = true
        const passed = await run()
        expect(passed.code, passed.stdout + '\n' + passed.stderr).toBe(0)
        expect(parse(passed).cases.map(c => c.status)).toEqual(cases.map(() => 'passed'))
        checkLifecycle()
        good = false
        const failed = await run()
        expect(failed.code, failed.stdout + '\n' + failed.stderr).toBe(1)
        expect(parse(failed).cases.map(c => ({ status: c.status, last: c.steps.at(-1)?.status }))).toEqual(
          cases.map(() => ({ status: 'failed', last: 'failed' })),
        )
        checkLifecycle()
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
      expect(requests).toBe(4)
      expect(responses).toBe(4)
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      if (socketServer.listening) await new Promise<void>(resolve => socketServer.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
