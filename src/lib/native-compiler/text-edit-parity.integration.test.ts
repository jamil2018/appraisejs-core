import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'

const requireRuntime = createRequire(process.env.APPRAISE_NATIVE_RUNTIME_PACKAGE || import.meta.url)
const literal = 'a雪'
type Mode = 'ordinary' | 'empty' | 'readonly' | 'disabled' | 'duplicate' | 'detach'
type Action = 'fill' | 'clear'
type Path = 'canonical' | 'playwright' | 'webdriver' | 'cdp'

// Record only event metadata and equality with synthetic fixtures. Neither raw field values nor driver messages leave memory.
const html = `<!doctype html><meta charset="utf-8"><input class="edit" id="initial"><input id="other"><button id="away">Done</button>
<script>
const mode = location.search.slice(1)
const initial = document.querySelector('#initial'), other = document.querySelector('#other')
initial.value = mode === 'empty' ? '' : 'seed'
initial.disabled = mode === 'disabled'
initial.readOnly = mode === 'readonly'
if (mode === 'duplicate') other.className = 'edit'
const events = []
for (const type of ['focus','keydown','keypress','keyup','beforeinput','input','change','blur']) {
  document.addEventListener(type, e => {
    if (e.target !== initial && e.target !== other) return
    const kind = e.inputType || (e.key ? (e.key === 'Delete' ? 'Delete' : 'printable') : '')
    events.push((e.target === other ? 'other/' : '') + type + (kind ? ':' + kind : '') + (e.isTrusted ? '' : '!'))
  }, true)
}
if (mode === 'detach') {
  other.value = 'fallback seed'
  initial.addEventListener('focus', () => { initial.remove(); other.focus(); other.select() }, {once:true})
}
window.readProbe = () => ({
  initial: initial.value === 'seed' ? 'seed' : initial.value === '' ? 'empty' : initial.value === ${JSON.stringify(literal)} ? 'filled' : 'unexpected',
  other: other.value === 'fallback seed' ? 'original' : other.value === '' ? 'empty' : other.value === ${JSON.stringify(literal)} ? 'filled' : 'unexpected',
  focus: document.activeElement.id || 'body', events: [...events]
})
</script>`

type Probe = { initial: string; other: string; focus: string; events: string[] }
const server = createServer((_, response) =>
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html),
)
async function launchDriver() {
  const { Builder } = requireRuntime('selenium-webdriver')
  const chrome = requireRuntime('selenium-webdriver/chrome')
  const options = new chrome.Options().addArguments('--headless=new', '--disable-dev-shm-usage')
  if (process.env.APPRAISE_QA_NO_SANDBOX === '1') options.addArguments('--no-sandbox')
  if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN)
  return new Builder()
    .forBrowser('chrome')
    .setChromeOptions(options)
    .setChromeService(new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH))
    .build()
}
describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('loopback direct text edit driver comparison', () => {
  let baseUrl: string
  let browser: Awaited<ReturnType<typeof chromium.launch>>
  let page: Page
  let driver: Awaited<ReturnType<typeof launchDriver>>
  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Loopback fixture unavailable')
    baseUrl = 'http://127.0.0.1:' + address.port
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      args: process.env.APPRAISE_QA_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
    })
    page = await browser.newPage()
    page.setDefaultTimeout(900)
    driver = await launchDriver()
  }, 30_000)
  afterAll(async () => {
    try {
      await driver?.quit()
    } finally {
      await browser?.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
  async function edit(path: Path, action: Action) {
    if (path === 'canonical') {
      await executeBrowserOperation(action === 'clear' ? 'browser.input.clear@1' : 'browser.forms.fill@1', {
        world: { page },
        baseUrl,
        inputs: action === 'clear' ? { elementName: '.edit' } : { target: '.edit', value: literal },
        resolveLocator: ref => page.locator(String(ref)),
        resolveSelector: ref => String((ref as { id: string }).id),
      })
      return
    }
    if (path === 'playwright') {
      const locator = page.locator('.edit')
      if (action === 'clear') await locator.clear()
      else await locator.fill(literal)
      return
    }
    const matches = await driver.findElements(requireRuntime('selenium-webdriver').By.css('.edit'))
    // WebDriver findElement alone chooses the first. Apply the reviewed single-match boundary before either candidate.
    if (matches.length !== 1) throw new Error('Cardinality')
    if (path === 'webdriver') {
      await matches[0].clear()
      if (action === 'fill') await matches[0].sendKeys(literal)
      return
    }
    const ready = await driver.executeScript(
      `
      const element = arguments[0]
      if (!(element instanceof HTMLInputElement) || element.type !== 'text' || element.disabled || element.readOnly) return false
      element.focus()
      if (!element.isConnected || document.activeElement !== element) return false
      element.select()
      return element.isConnected && document.activeElement === element
    `,
      matches[0],
    )
    if (!ready) throw new Error('Uneditable')
    if (action === 'fill') await driver.sendDevToolsCommand('Input.insertText', { text: literal })
    else {
      const key = { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 }
      await driver.sendDevToolsCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      await driver.sendDevToolsCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    }
  }
  async function sample(path: Path, mode: Mode, action: Action) {
    const usePage = path === 'canonical' || path === 'playwright'
    const url = baseUrl + '/?' + mode
    if (usePage) await page.goto(url)
    else await driver.get(url)
    let rejected = false
    try {
      await edit(path, action)
    } catch (error) {
      rejected = true
      if (path === 'canonical' && mode === 'duplicate')
        expect((error as { code?: string }).code).toBe('operation_locator_cardinality')
    }
    const read = async (): Promise<Probe> =>
      usePage ? page.evaluate('window.readProbe()') : driver.executeScript('return window.readProbe()')
    const before = await read()
    if (usePage) await page.locator('#away').focus()
    else await driver.executeScript("document.querySelector('#away').focus()")
    const after = await read()
    expect(after.focus).toBe('away')
    return { rejected, ...before, afterBlur: after.events.slice(before.events.length) }
  }
  for (const path of ['canonical', 'playwright', 'webdriver', 'cdp'] as const) {
    describe(path, () => {
      it('checks exact replacement values and trusted event sequences through blur', async () => {
        for (const mode of ['ordinary', 'empty'] as const) {
          const fill = await sample(path, mode, 'fill')
          const clear = await sample(path, mode, 'clear')
          // An exclamation mark denotes an untrusted event. Unicode WebDriver keys can have no key name.
          const w3cClear = mode === 'ordinary' ? ['focus', 'change!', 'blur'] : []
          const w3cTyping = [
            'focus',
            'keydown:printable',
            'keypress:printable',
            'beforeinput:insertText',
            'input:insertText',
            'keyup:printable',
            'keydown',
            'keypress',
            'beforeinput:insertText',
            'input:insertText',
            'keyup',
          ]
          expect(fill).toEqual({
            rejected: false,
            initial: 'filled',
            other: 'empty',
            focus: 'initial',
            events:
              path === 'webdriver'
                ? [...w3cClear, ...w3cTyping]
                : ['focus', 'beforeinput:insertText', 'input:insertText'],
            afterBlur: ['change', 'blur'],
          })
          const deletion = ['focus', 'keydown:Delete', 'beforeinput:deleteContentForward']
          if (mode === 'ordinary') deletion.push('input:deleteContentForward')
          deletion.push('keyup:Delete')
          expect(clear).toEqual({
            rejected: false,
            initial: 'empty',
            other: 'empty',
            focus: path === 'webdriver' ? 'body' : 'initial',
            events: path === 'webdriver' ? w3cClear : deletion,
            afterBlur: path === 'webdriver' ? [] : mode === 'ordinary' ? ['change', 'blur'] : ['blur'],
          })
        }
      })
      it('refuses disabled, readonly and duplicate targets before mutation', async () => {
        for (const mode of ['disabled', 'readonly', 'duplicate'] as const) {
          for (const action of ['fill', 'clear'] as const) {
            expect(await sample(path, mode, action), mode + ' ' + action).toEqual({
              rejected: true,
              initial: 'seed',
              other: 'empty',
              focus: 'body',
              events: [],
              afterBlur: [],
            })
          }
        }
      }, 15_000)
      it('observes the actual recipient after synchronous focus-time detachment', async () => {
        const transfer = ['focus', 'blur', 'other/focus']
        for (const action of ['fill', 'clear'] as const) {
          const outcome = await sample(path, 'detach', action)
          if (path === 'cdp') {
            expect(outcome).toEqual({
              rejected: true,
              initial: 'seed',
              other: 'original',
              focus: 'other',
              events: transfer,
              afterBlur: ['other/blur'],
            })
          } else if (path === 'webdriver') {
            expect(outcome).toEqual({
              rejected: action === 'fill',
              initial: 'empty',
              other: 'original',
              focus: 'body',
              events: [...transfer, 'other/blur'],
              afterBlur: [],
            })
          } else {
            const delivered =
              action === 'fill'
                ? ['beforeinput:insertText', 'input:insertText']
                : ['keydown:Delete', 'beforeinput:deleteContentForward', 'input:deleteContentForward', 'keyup:Delete']
            expect(outcome).toEqual({
              rejected: false,
              initial: 'seed',
              other: action === 'fill' ? 'filled' : 'empty',
              focus: 'other',
              events: [...transfer, ...delivered.map(event => 'other/' + event)],
              afterBlur: ['other/change', 'other/blur'],
            })
          }
        }
      })
    })
  }
})
