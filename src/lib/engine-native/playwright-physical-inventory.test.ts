import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { parsePlaywrightNativeResult } from './playwright-result'

const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
const assert = (elementName: string, elementText: string): Action => [
  'browser.text.assertion.assert.element.equals.text',
  { elementName, elementText, shouldEqual: true },
]
function actionsFor(origin: string): Action[] {
  return [
    ['browser.navigation.navigate.to.environment.base.url', {}],
    ['browser.navigation.assertion.assert.url.route.equals', { route: '/' }],
    ['browser.browser.assertion.assert.full.url', { expected: origin + '/' }],
    ['browser.navigation.reload', {}],
    ['browser.assertions.visible', { target: '#field' }],
    ['browser.assertions.text', { target: '#title', text: 'Inventory' }],
    ['browser.assertions.text-contains', { elementName: '#title', elementText: 'Inventory', shouldContain: true }],
    ['browser.assertions.ordered.texts', { target: '.ordered', expectedTexts: ['One', 'Two'] }],
    ['browser.element.property.assertion.assert.element.count', { elementName: '.ordered', expected: 2 }],
    ['browser.element.state.assertion.assert.element.enabled', { elementName: '#field', expected: true }],
    [
      'browser.element.property.assertion.assert.element.bounding.box',
      { elementName: '#pagepoint', x: 20, y: 20, width: 100, height: 50 },
    ],
    ['browser.forms.fill', { target: '#field', value: 'text' }],
    ['browser.keyboard.focus', { target: '#field' }],
    ['browser.keyboard.press.key.on.element', { elementName: '#field', key: 'End' }],
    ['browser.keyboard.hold.keyboard.key.down', { key: 'Shift' }],
    ['browser.keyboard.press', { key: 'ArrowLeft' }],
    assert('#keys', 'held'),
    ['browser.keyboard.release.keyboard.key', { key: 'Shift' }],
    assert('#release', 'released'),
    ['browser.click.double.click', { elementName: '#double' }],
    assert('#doubleResult', 'double'),
    ['browser.click.right.click', { elementName: '#right' }],
    assert('#rightResult', 'right'),
    ['browser.hover.hover', { elementName: '#hover' }],
    assert('#hoverResult', 'hover'),
    ['browser.pointer.click.element.coordinates', { elementName: '#elementpoint', x: 20, y: 10 }],
    assert('#elementResult', 'element'),
    ['browser.pointer.click.page.coordinates', { x: 40, y: 40 }],
    assert('#pageResult', 'page'),
    ['browser.pointer.force.click.element', { elementName: '#force' }],
    assert('#forceResult', 'force'),
    ['browser.pointer.drag.element.to.element', { sourceName: '#drag', targetName: '#drop' }],
    assert('#dragResult', 'dropped'),
    ['browser.mouse.click', { target: '#startWait' }],
    ['browser.synchronization.wait.for.element.state', { elementName: '#late', state: 'visible' }],
    ['browser.wait.wait.for.element', { elementName: '#late' }],
    ['browser.wait.wait.for.element.to.disappear', { elementName: '#late' }],
    ['browser.mouse.click', { target: '#startRequest' }],
    ['browser.synchronization.wait.for.request', { urlPart: '/request-observed' }],
    ['browser.mouse.click', { target: '#startResponse' }],
    ['browser.synchronization.wait.for.response', { urlPart: '/response-observed', status: 200 }],
    ['browser.pointer.scroll.element.into.view', { elementName: '#bottom' }],
    ['browser.pointer.scroll.page.by.offset', { x: 0, y: -350 }],
    ['browser.synchronization.wait.for.element.text', { elementName: '#scrollResult', expectedText: 'wheel-observed' }],
    assert('#final', 'expected'),
  ]
}
const fixture = (final: () => string) =>
  createServer((req, res) => {
    if (req.url?.endsWith('-observed')) {
      res.end('observed')
      return
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><title>Inventory</title>
  <style>body{margin:0;padding:90px 20px 20px}#pagepoint{position:absolute;top:20px;left:20px;width:100px;height:50px;padding:0;box-sizing:border-box}.widget{height:30px}#bottom{margin-top:1400px;height:700px}#scrollResult{position:fixed;top:0;right:0}</style>
  <button id="pagepoint" onclick="pageResult.textContent='page'">Point</button>
  <h2 id="title">Inventory</h2><p class="ordered">One</p><p class="ordered">Two</p>
  <input id="field" onkeydown="if(event.key==='ArrowLeft'&&event.shiftKey)document.getElementById('keys').textContent='held'" onkeyup="if(event.key==='Shift')document.getElementById('release').textContent='released'">
  <p id="keys"></p><p id="release"></p>
  <button id="double" ondblclick="doubleResult.textContent='double'">Double</button><span id="doubleResult"></span>
  <button id="right" oncontextmenu="event.preventDefault();rightResult.textContent='right'">Right</button><span id="rightResult"></span>
  <button id="hover" onmouseover="hoverResult.textContent='hover'">Hover</button><span id="hoverResult"></span>
  <button id="elementpoint" onclick="elementResult.textContent='element'">Element point</button><span id="elementResult"></span><p id="pageResult"></p>
  <button id="force" onclick="forceResult.textContent='force'">Force</button><span id="forceResult"></span>
  <div id="drag" draggable="true" class="widget" ondragstart="event.dataTransfer.setData('text/plain','drag')">Drag</div>
  <div id="drop" class="widget" ondragover="event.preventDefault()" ondrop="event.preventDefault();dragResult.textContent='dropped'">Drop</div><p id="dragResult"></p>
  <button id="startWait" onclick="setTimeout(()=>{const p=document.createElement('p');p.id='late';p.textContent='Late';document.body.append(p);setTimeout(()=>p.remove(),1500)},500)">Wait</button>
  <button id="startRequest" onclick="setTimeout(()=>fetch('/request-observed'),1000)">Request</button>
  <button id="startResponse" onclick="setTimeout(()=>fetch('/response-observed'),1000)">Response</button>
  <p id="scrollResult"></p><div id="bottom">Bottom</div><p id="final">${final()}</p>
  <script>addEventListener('wheel',()=>document.getElementById('scrollResult').textContent='wheel-observed')</script>`)
  })
function prepare(actions: Action[]) {
  const steps = actions.map(([operationId, inputs], i) => ({
    operationId,
    inputs,
    version: '1' as const,
    stepId: 'step-' + i,
    action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
  }))
  return {
    steps,
    artifact: preparePlaywrightArtifact({
      cases: [{ caseId: 'inventory', scenarioRevisionId: 'rev', title: 'Native physical coverage gap', steps }],
    }),
  }
}
it('admits every complementary direct stock Action with exact inputs', () => {
  const { steps, artifact } = prepare(actionsFor('http://127.0.0.1:8100'))
  expect(artifact.stepMappings.length).toBe(steps.length)
})
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical complementary Action inventory',
  () => {
    it('exercises exact stock gestures, keyboard, waits, navigation, collections and bounds with real Chrome and a changed target', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'pw-physical-inventory-'))
      let final = 'expected'
      const server = fixture(() => final)
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('Fixture address absent')
        const origin = 'http://127.0.0.1:' + address.port
        const { steps, artifact } = prepare(actionsFor(origin))
        for (const [name, changed] of [
          ['review', false],
          ['export', false],
          ['changed', true],
        ] as const) {
          final = changed ? 'changed' : 'expected'
          const cwd = path.join(root, name)
          for (const file of artifact.files) {
            const p = path.join(cwd, file.path)
            await mkdir(path.dirname(p), { recursive: true })
            await writeFile(p, file.source)
          }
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
                APPRAISE_BASE_URL: origin,
              },
            },
          ).then(
            result => ({ code: 0, ...result }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(changed ? 1 : 0)
          const output = parsePlaywrightNativeResult({
            reportText: await readFile(path.join(cwd, 'test-results/report.json'), 'utf8'),
            exitCode: changed ? 1 : 0,
            expectedCases: [{ caseId: 'inventory', stepIds: steps.map(s => s.stepId) }],
          })
          expect(output.cases[0].steps.slice(0, -1).every(s => s.status === 'passed')).toBe(true)
          expect(output.cases[0].steps.at(-1)?.status).toBe(changed ? 'failed' : 'passed')
          for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 200000)
  },
)
