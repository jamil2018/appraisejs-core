import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { parseSeleniumNativeResult } from './selenium-result'

const exec = promisify(execFile)
const action = { id: 'stock', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
type Input = Record<string, string | number | boolean | string[]>
const s = (stepId: string, operationId: string, inputs: Input = {}) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  locatorMode: 'strict' as const,
  action,
})
const open = s('open', 'browser.navigation.navigate.to.environment.base.url')
const fixture = (caseId: string, steps: ReturnType<typeof s>[]) => ({
  caseId,
  scenarioRevisionId: 'rev-' + caseId,
  title: caseId,
  steps: [open, ...steps],
})
const forms = fixture('forms', [
  s('check', 'browser.input.check', { elementName: '#box' }),
  s('checked', 'browser.assertions.checked', { target: '#box', checked: true }),
  s('uncheck', 'browser.input.uncheck', { elementName: '#box' }),
  s('unchecked', 'browser.assertions.checked', { target: '#box', checked: false }),
  s('choose-radio', 'browser.forms.choose.radio.control', { elementName: '#radio' }),
  s('radio-checked', 'browser.assertions.checked', { target: '#radio', checked: true }),
  s('select-label', 'browser.forms.select.dropdown.option.by.label', { elementName: '#select', label: 'Beta' }),
  s('selected-label', 'browser.assertions.value', { target: '#select', value: 'b' }),
  s('select-value', 'browser.forms.select.dropdown.option.by.value', { elementName: '#select', value: 'a' }),
  s('selected-value', 'browser.assertions.value', { target: '#select', value: 'a' }),
  s('select-index', 'browser.forms.select.dropdown.option.by.index', { elementName: '#select', index: 2 }),
  s('selected-index', 'browser.assertions.value', { target: '#select', value: 'c' }),
  s('select-name', 'browser.input.select.dropdown.option', { elementName: '#select', optionName: 'Beta' }),
  s('selected-name', 'browser.assertions.value', { target: '#select', value: 'b' }),
  s('forms-verdict', 'browser.assertions.text', { target: '#verdict', text: 'Ready' }),
])
const states = fixture('states', [
  s('visible', 'browser.assertions.visible', { target: '#visible' }),
  s('hidden', 'browser.assertions.hidden', { target: '#hidden' }),
  s('absent-hidden', 'browser.assertions.hidden', { target: '#absent' }),
  s('visibility', 'browser.assertions.visibility', { elementName: '#hidden', isVisible: false }),
  s('attached', 'browser.element.state.assertion.assert.element.attached', { elementName: '#visible', expected: true }),
  s('detached', 'browser.element.state.assertion.assert.element.attached', { elementName: '#absent', expected: false }),
  s('enabled', 'browser.element.state.assertion.assert.element.enabled', { elementName: '#edit', expected: true }),
  s('active', 'browser.active.state.assertion.assert.element.active', { elementName: '#disabled', isActive: false }),
  s('editable', 'browser.element.state.assertion.assert.element.editable', { elementName: '#edit', expected: true }),
  s('readonly', 'browser.element.state.assertion.assert.element.editable', {
    elementName: '#readonly',
    expected: false,
  }),
  s('focus-input', 'browser.mouse.click', { target: '#edit' }),
  s('focused', 'browser.element.state.assertion.assert.element.focused', { elementName: '#edit', expected: true }),
  s('empty', 'browser.element.state.assertion.assert.element.empty', { elementName: '#edit', expected: true }),
  s('attribute', 'browser.element.property.assertion.assert.element.attribute', {
    elementName: '#readonly',
    attribute: 'readonly',
    expected: '',
  }),
  s('class', 'browser.element.property.assertion.assert.element.class', {
    elementName: '#visible',
    className: 'item',
    shouldHave: true,
  }),
  s('css', 'browser.element.property.assertion.assert.element.css.property', {
    elementName: '#visible',
    property: 'display',
    expected: 'block',
  }),
  s('count', 'browser.element.property.assertion.assert.element.count', { elementName: '.item', expected: 2 }),
  s('ordered', 'browser.assertions.ordered.texts', { target: '.item', expectedTexts: ['Alpha', 'Beta'] }),
  s('states-verdict', 'browser.assertions.text', { target: '#verdict', text: 'Ready' }),
])
const waits = fixture('waits', [
  s('goto', 'browser.navigation.goto', { url: '/second' }),
  s('wait-url', 'browser.synchronization.wait.for.url', { expected: '/second' }),
  s('wait-route', 'browser.wait.wait.for.url.route', { route: '/second' }),
  s('route', 'browser.navigation.assertion.assert.url.route.equals', { route: '/second' }),
  s('load', 'browser.synchronization.wait.for.load.state', { state: 'load' }),
  s('page-ready', 'browser.waits.page-ready'),
  s('wait-attached', 'browser.synchronization.wait.for.element.state', { elementName: '#delayed', state: 'attached' }),
  s('wait-visible', 'browser.wait.wait.for.element', { elementName: '#delayed' }),
  s('wait-text', 'browser.synchronization.wait.for.element.text', {
    elementName: '#delayed',
    expectedText: 'READY now',
  }),
  s('wait-value', 'browser.synchronization.wait.for.input.value', { elementName: '#updated', expectedValue: 'yes' }),
  s('wait-hidden', 'browser.wait.wait.for.element.to.disappear', { elementName: '#transient' }),
  s('wait-detached', 'browser.synchronization.wait.for.element.state', { elementName: '#removed', state: 'detached' }),
  s('back', 'browser.navigation.go.back'),
  s('back-title', 'browser.browser.assertion.assert.page.title', { expected: 'Main fixture' }),
  s('forward', 'browser.browser.state.go.forward'),
  s('forward-title', 'browser.browser.assertion.assert.page.title', { expected: 'Second fixture' }),
  s('waits-verdict', 'browser.assertions.text', { target: '#verdict', text: 'Ready' }),
])
const frames = fixture('frames', [
  s('frame-click', 'browser.tabs.frames.dialogs.click.element.inside.frame', {
    frameName: '#frame',
    elementName: '#frame-button',
  }),
  s('frame-result', 'browser.assertions.text', { target: '#frame-status', text: 'clicked' }),
  s('frame-fill', 'browser.tabs.frames.dialogs.fill.element.inside.frame', {
    frameName: '#frame',
    elementName: '#frame-input',
    value: 'hello',
  }),
  s('frame-value-result', 'browser.assertions.text', { target: '#frame-status', text: 'hello' }),
  s('popup', 'browser.tabs.frames.dialogs.click.and.switch.to.popup', { elementName: '#popup' }),
  s('popup-title', 'browser.browser.assertion.assert.page.title', { expected: 'Popup fixture' }),
  s('switch-main', 'browser.tabs.frames.dialogs.switch.browser.tab', { index: 0 }),
  s('main-title', 'browser.browser.assertion.assert.page.title', { expected: 'Main fixture' }),
  s('switch-popup', 'browser.tabs.frames.dialogs.switch.browser.tab', { index: 1 }),
  s('close-popup', 'browser.tabs.frames.dialogs.close.current.browser.tab'),
  s('final-main-title', 'browser.browser.assertion.assert.page.title', { expected: 'Main fixture' }),
  s('frames-verdict', 'browser.assertions.text', { target: '#verdict', text: 'Ready' }),
])
const cases = [forms, states, waits, frames]
const expectedCases = cases.map(({ caseId, steps }) => ({ caseId, stepIds: steps.map(step => step.stepId) }))
const canRun = !!process.env.CHROME_BIN && !!process.env.CHROMEDRIVER_PATH

it.skipIf(!canRun)(
  'qualifies native browser coverage and changed fixture using retained source copies',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-extended-'))
    const artifact = prepareSeleniumArtifact({ cases, changesData: true })
    let verdict = 'Ready'
    const server = createServer((req, res) => {
      let html = ''
      if (req.url === '/frame')
        html =
          '<button id="frame-button" onclick="parent.document.querySelector(\'#frame-status\').textContent=\'clicked\'">Click</button><input id="frame-input" oninput="parent.document.querySelector(\'#frame-status\').textContent=this.value">'
      else if (req.url === '/popup') html = '<title>Popup fixture</title>'
      else if (req.url === '/second')
        html =
          '<title>Second fixture</title><p id="verdict">' +
          verdict +
          '</p><input id="updated"><p id="transient">temporary</p><p id="removed">later removed</p><script>setTimeout(()=>{let p=document.createElement("p");p.id="delayed";p.textContent="Ready   now";document.body.append(p);document.querySelector("#updated").value="yes";document.querySelector("#transient").hidden=true;document.querySelector("#removed").remove()},300)</script>'
      else
        html =
          '<title>Main fixture</title><p id="verdict">' +
          verdict +
          '</p><input type="checkbox" id="box"><input type="radio" id="radio" name="r"><select id="select"><option value="a">Alpha</option><option value="b">Beta</option><option value="c">Gamma</option></select><div id="visible" class="item">Alpha</div><div class="item">Beta</div><div id="hidden" hidden>hidden</div><input id="edit"><input id="disabled" disabled><input id="readonly" readonly><p id="frame-status"></p><iframe id="frame" src="/frame"></iframe><a target="_blank" id="popup" href="/popup">Popup</a>'
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>' + html)
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test server port')
      const env = {
        ...process.env,
        APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
        APPRAISE_ALLOW_CHANGES: 'true',
        APPRAISE_NATIVE_LIFECYCLE_SOCKET: '',
      }
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const destination = path.join(cwd, file.path)
          await mkdir(path.dirname(destination), { recursive: true })
          await writeFile(destination, file.source)
        }
        await exec(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
          { cwd, timeout: 120000 },
        )
        const run = () =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env,
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        verdict = 'Ready'
        const good = await run()
        expect(good.code, good.stdout + '\n' + good.stderr).toBe(0)
        const parsedGood = parseSeleniumNativeResult({ reportText: good.stdout, exitCode: good.code, expectedCases })
        for (const row of parsedGood.cases) {
          expect(row.status).toBe('passed')
          expect(row.steps.every(step => step.status === 'passed')).toBe(true)
        }
        verdict = 'Changed'
        const bad = await run()
        expect(bad.code, bad.stdout + '\n' + bad.stderr).toBe(1)
        const parsedBad = parseSeleniumNativeResult({ reportText: bad.stdout, exitCode: bad.code, expectedCases })
        for (const row of parsedBad.cases) {
          expect(row.status).toBe('failed')
          expect(row.steps.slice(0, -1).every(step => step.status === 'passed')).toBe(true)
          expect(row.steps.at(-1)).toMatchObject({ stepId: row.caseId + '-verdict', status: 'failed' })
          expect(row.steps.at(-1)?.error).toContain('Changed')
        }
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
