import { spawn } from 'node:child_process'
import path from 'node:path'
import { Builder, By, type WebDriver, type WebElement } from 'selenium-webdriver'
import chrome from 'selenium-webdriver/chrome.js'
import type { StepDefinition } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { seleniumReviewedInputs } from '@/lib/engine-native/selenium-custom-action'
import { browserArguments, type ActionTryPage, type ActionTryResult } from './action-try'
import { ServiceError } from '@/services/shared/errors'

const simpleSelector = /^(?:css=)?(?:[.#][A-Za-z_][A-Za-z0-9_-]*|[a-z][a-z0-9-]*)$/
const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission')
  ? '--permission'
  : '--experimental-permission'
type BrowserExample = { name: string; inputs: Record<string, unknown> }
type Runnable = { compiledSource: string; definition: StepDefinition; exportName: string }
function boundedJson(value: unknown, limit: number) {
  try {
    return (JSON.stringify(value)?.length ?? 0) <= limit
  } catch {
    return false
  }
}
const clean = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 4000)

/** Native WebDriver stays in the parent. Only explicit browser operations cross the isolation boundary. */
function runRestrictedExample(
  driver: WebDriver,
  page: ActionTryPage,
  runnable: Runnable,
  inputs: Record<string, unknown>,
  signal: AbortSignal,
) {
  const runner = path.join(process.cwd(), 'scripts/action-selenium-runner.mjs')
  const handles = new Map<number, WebElement>()
  const fail = (message: string) => {
    throw new Error(message)
  }
  const call = async (method: string, args: unknown[]) => {
    if (method === 'driver.getTitle' && args.length === 0) return driver.getTitle()
    if (method === 'driver.getCurrentUrl' && args.length === 0) return driver.getCurrentUrl()
    if (method === 'resolveLocator' && args.length === 1 && typeof args[0] === 'string') {
      const reference = args[0]
      if (!Object.hasOwn(page.selectors, reference)) return fail('Unknown reviewed Selenium locator reference')
      const selector = page.selectors[reference]
      if (!simpleSelector.test(selector)) return fail('Selenium trial requires a simple reviewed CSS locator')
      const elements = await driver.findElements(By.css(selector.replace(/^css=/, '')))
      if (elements.length !== 1) return fail('Reviewed Selenium locator must match exactly one element')
      handles.set(handles.size + 1, elements[0]!)
      return handles.size
    }
    const element = typeof args[0] === 'number' ? handles.get(args[0]) : undefined
    if (!element) return fail('Unknown Selenium element handle')
    if (args.length === 1) {
      switch (method) {
        case 'element.getText':
          return element.getText()
        case 'element.isDisplayed':
          return element.isDisplayed()
        case 'element.isEnabled':
          return element.isEnabled()
        case 'element.isSelected':
          return element.isSelected()
        case 'element.click':
          return element.click()
        case 'element.clear':
          return element.clear()
      }
    }
    if (args.length === 2 && typeof args[1] === 'string' && args[1].length <= 2000) {
      if (method === 'element.getProperty') return element.getProperty(args[1])
      if (method === 'element.getAttribute') return element.getAttribute(args[1])
    }
    if (
      method === 'element.sendKeys' &&
      args.length > 1 &&
      args.slice(1).every(v => typeof v === 'string' && v.length <= 2000)
    )
      return element.sendKeys(...(args.slice(1) as string[]))
    return fail('This WebDriver method is not supported in the isolated Selenium authoring trial')
  }
  return new Promise<{ ok: boolean; error?: string; logs: string[] }>(resolve => {
    if (signal.aborted) {
      resolve({ ok: false, error: 'Trying the Action was stopped.', logs: [] })
      return
    }
    const child = spawn(
      process.execPath,
      [permissionFlag, '--allow-fs-read=' + runner, '--disallow-code-generation-from-strings', runner],
      {
        env: { NODE_ENV: 'production' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
      },
    )
    let settled = false
    let calls = 0
    let activeCalls = 0
    let started = false
    const finish = (ok: boolean, error?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      child.kill('SIGKILL')
      resolve({ ok, error, logs: [] })
    }
    const abort = () => finish(false, 'Trying the Action was stopped.')
    const timer = setTimeout(() => finish(false, 'Selenium trial timed out.'), 45000)
    signal.addEventListener('abort', abort, { once: true })
    const send = (message: Record<string, unknown>) => {
      if (!settled && child.connected) child.send(message, () => undefined)
    }
    child.on('message', (message: unknown) => {
      if (settled || !message || typeof message !== 'object') return
      const msg = message as Record<string, unknown>
      if (msg.type === 'ready' && !started) {
        started = true
        send({
          type: 'start',
          module: 'data:text/javascript;base64,' + Buffer.from(runnable.compiledSource).toString('base64'),
          exportName: runnable.exportName,
          inputs,
          baseUrl: page.baseUrl,
        })
      } else if (msg.type === 'done' && started) {
        finish(
          msg.ok === true && activeCalls === 0,
          activeCalls
            ? 'Selenium Action left unresolved browser calls.'
            : typeof msg.error === 'string'
              ? msg.error.slice(0, 4000)
              : undefined,
        )
      } else if (
        msg.type === 'call' &&
        started &&
        typeof msg.id === 'number' &&
        typeof msg.method === 'string' &&
        Array.isArray(msg.args)
      ) {
        if (++calls > 1000 || !boundedJson(msg.args, 10000))
          return finish(false, 'Selenium trial browser call limit exceeded.')
        activeCalls++
        void Promise.resolve()
          .then(() => call(msg.method as string, msg.args as unknown[]))
          .then(
            value => {
              activeCalls--
              if (!boundedJson(value, 262144)) return finish(false, 'Browser reply exceeded its limit.')
              send({ type: 'result', id: msg.id, ok: true, value })
            },
            error => {
              activeCalls--
              send({ type: 'result', id: msg.id, ok: false, error: clean(error) })
            },
          )
      } else finish(false, 'Unexpected message from the Selenium trial worker.')
    })
    child.once('error', error => finish(false, clean(error)))
    child.once('close', () => finish(false, 'Selenium trial stopped without a result.'))
  })
}

export async function tryOnSeleniumPage(
  page: ActionTryPage,
  runnable: Runnable,
  examples: BrowserExample[],
  signal?: AbortSignal,
): Promise<ActionTryResult[]> {
  const address = new URL(page.url)
  if (
    !['http:', 'https:'].includes(address.protocol) ||
    address.username ||
    address.password ||
    address.origin !== new URL(page.baseUrl).origin
  )
    throw new ServiceError('Invalid Selenium trial target.', 'VALIDATION')
  const args = browserArguments(address)
  const limit = AbortSignal.any([AbortSignal.timeout(180000), ...(signal ? [signal] : [])])
  const results: ActionTryResult[] = []
  for (const example of examples) {
    const start = Date.now()
    if (limit.aborted) throw new ServiceError('Trying the Action was stopped.', 'CONFLICT')
    let driver: WebDriver | undefined
    try {
      const inputs = seleniumReviewedInputs(
        { definition: runnable.definition, locatorBindings: page.selectors },
        example.inputs,
      )
      const references = runnable.definition.inputs
        .filter(input => input.type === 'locator')
        .map(input => inputs[input.name])
        .filter((value): value is string => typeof value === 'string')
      const scopedPage = {
        ...page,
        selectors: Object.fromEntries(references.map(reference => [reference, page.selectors[reference]])),
      }
      if (Object.values(scopedPage.selectors).some(value => !simpleSelector.test(value)))
        throw new Error('Selenium trial requires simple reviewed CSS locators.')
      const options = new chrome.Options()
      options.addArguments('--headless=new', ...args)
      if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN)
      const builder = new Builder().forBrowser('chrome').setChromeOptions(options)
      if (process.env.CHROMEDRIVER_PATH)
        builder.setChromeService(new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH))
      driver = await builder.build()
      await driver.manage().setTimeouts({ pageLoad: 15000, script: 15000, implicit: 0 })
      await driver.get(page.url)
      if (new URL(await driver.getCurrentUrl()).origin !== address.origin)
        throw new Error('Selenium trial page redirected outside the chosen environment')
      const result = await runRestrictedExample(driver, scopedPage, runnable, inputs, limit)
      const url = await driver.getCurrentUrl()
      if (new URL(url).origin !== address.origin)
        throw new Error('Selenium trial navigated outside the chosen environment')
      await driver.quit()
      driver = undefined
      results.push({
        ...result,
        output: result.ok ? {} : undefined,
        name: example.name,
        url,
        durationMs: Date.now() - start,
      })
    } catch (error) {
      results.push({ ok: false, error: clean(error), name: example.name, logs: [], durationMs: Date.now() - start })
    } finally {
      if (driver) await driver.quit()
    }
  }
  return results
}
