import { z } from 'zod'
import type { NativeTarget } from './compiler'
import { nativeOperation } from './capabilities'

export const journeyOperation = {
  goto: 'browser.navigation.goto',
  route: 'browser.navigation.assertion.assert.url.route.equals',
  fill: 'browser.forms.fill',
  clear: 'browser.input.clear',
  click: 'browser.mouse.click',
  press: 'browser.keyboard.press.key.on.element',
  wait: 'browser.synchronization.wait.for.element.state',
  visible: 'browser.assertions.visible',
  text: 'browser.assertions.text',
  contains: 'browser.assertions.text-contains',
  equals: 'browser.text.assertion.assert.element.equals.text',
  value: 'browser.assertions.value',
  enabled: 'browser.element.state.assertion.assert.element.enabled',
  count: 'browser.element.property.assertion.assert.element.count',
  orderedTexts: 'browser.assertions.ordered.texts',
} as const

/** A slow page gets longer than the short read-only checks: real Journeys submit searches and forms. */
export const journeyTimeoutMs = 15000

const text = z.string().max(2000)
const selector = text.min(1)
const keyName =
  /^(?:Enter|Tab|Escape|Backspace|Delete|Space|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|[!-~])$/
const states = z.enum(['attached', 'detached', 'visible', 'hidden'])

const contract = (locator: string | undefined, inputs: z.ZodRawShape) => ({
  locator,
  inputs: z.object({ ...inputs, ...(locator && { [locator]: selector }) }).strict(),
})
const contracts = new Map([
  // The compiled plan keeps only the page path. The target site is a separate deployment input.
  [journeyOperation.goto as string, contract(undefined, { url: text.regex(/^\/(?![/\\])/) })],
  [journeyOperation.route, contract(undefined, { route: text.regex(/^\//) })],
  [journeyOperation.fill, contract('target', { value: text })],
  [journeyOperation.clear, contract('elementName', {})],
  [journeyOperation.click, contract('target', {})],
  [journeyOperation.press, contract('elementName', { key: z.string().regex(keyName) })],
  [journeyOperation.wait, contract('elementName', { state: states })],
  [journeyOperation.visible, contract('target', {})],
  [journeyOperation.text, contract('target', { text })],
  [journeyOperation.contains, contract('elementName', { shouldContain: z.boolean(), elementText: text })],
  [journeyOperation.equals, contract('elementName', { shouldEqual: z.boolean(), elementText: text })],
  [journeyOperation.value, contract('target', { value: text })],
  [journeyOperation.enabled, contract('elementName', { expected: z.boolean() })],
  [journeyOperation.count, contract('elementName', { expected: z.number().int().min(0).max(10_000) })],
  [journeyOperation.orderedTexts, contract('target', { expectedTexts: z.array(text).max(200) })],
])
export const journeyContract = (operationId: string) => contracts.get(operationId)

type Inputs = Record<string, unknown>
type Step = { operationId: string; inputs: Inputs; locatorMode?: string }

/**
 * Selenium has no Playwright selector engines. Journeys use two of them, exact text and visibility, on top of CSS.
 * Anything else is refused instead of being approximated.
 */
function seleniumSelector(value: string) {
  const css = value.replace(/^css=/, '')
  const [, base, exact, visible] = /^(.*?)(?::text-is\(("(?:[^"\\]|\\.)*")\))?(:visible)?$/.exec(css) ?? []
  if (
    base === undefined ||
    /^(?:[\w-]+=|\/\/|\.\.|["'])|>>|:(?:text|has-text|visible|nth-match|light|left-of|right-of|above|below|near)\b/.test(
      base,
    )
  )
    return
  return {
    css: exact || !base ? base.replace(/(^|\s)$/, '$1*') : base,
    ...(exact && { text: String(JSON.parse(exact)) }),
    ...(visible && { visible: true }),
  }
}

export function supportsSelenium({ operationId, inputs, locatorMode }: Step) {
  if (locatorMode !== 'journey') return true
  const locator = journeyContract(operationId)?.locator
  // WebDriver types private-use characters as keys, and a line break can submit the form.
  if (operationId === journeyOperation.fill && /[\r\n\t\uE000-\uF8FF]/.test(String(inputs.value))) return false
  return !locator || !!seleniumSelector(String(inputs[locator]))
}

const literal = (value: unknown) => JSON.stringify(value)
const changesPage = new Set<string>([
  journeyOperation.fill,
  journeyOperation.clear,
  journeyOperation.click,
  journeyOperation.press,
])

/** The exact text that must appear because of this action, before another action or page follows. */
export function expectedChange(steps: Step[], index: number) {
  if (!changesPage.has(steps[index].operationId)) return
  for (const step of steps.slice(index + 1)) {
    if (
      changesPage.has(step.operationId) ||
      step.operationId === journeyOperation.route ||
      step.operationId === journeyOperation.goto ||
      step.operationId === nativeOperation.navigate ||
      step.operationId === nativeOperation.reload
    )
      return
    if (step.operationId === journeyOperation.equals && step.inputs.shouldEqual && step.locatorMode === 'journey')
      return step
  }
}

function locatorSource(value: unknown, target: NativeTarget) {
  if (target === 'playwright') return `page.locator(${literal(value)})`
  const parsed = seleniumSelector(String(value))
  if (!parsed) throw new Error('This selector has no Selenium equivalent.')
  return `page.locator(${literal(parsed)})`
}

const verify = (expected: unknown, subject: string, check: string) =>
  `return verify(${literal(String(expected))}, ${literal(subject)}, async () => ${check})`
const one = (locator: string, read: string) => `(await single(${locator})).${read}`

function stateCheck(locator: string, state: string) {
  if (state === 'visible') return `await ${locator}.count() === 1 && await ${locator}.isVisible()`
  if (state === 'attached') return `await ${locator}.count() === 1`
  if (state === 'detached') return `await ${locator}.count() === 0`
  return `await ${locator}.count() === 0 || await ${locator}.isHidden()`
}

function emitAction(step: Step, locator: string, change: Step | undefined, target: NativeTarget) {
  const { fill, clear, click } = journeyOperation
  const method = { [fill]: 'fill', [clear]: 'clear', [click]: 'click' }[step.operationId] ?? 'press'
  const value = step.inputs.value ?? step.inputs.key
  const args = value === undefined ? '{ timeout: timeoutMs }' : `${literal(value)}, { timeout: timeoutMs }`
  const observe = change
    ? `await rememberResults(${locatorSource(change.inputs.elementName, target)}, ${literal(change.inputs.elementText)})`
    : 'earlierResults = undefined'
  return `${observe}
    await ${locator}.${method}(${args})
    await settle()`
}

export function emitJourneyStep(step: Step, target: NativeTarget, change?: Step): string {
  const { operationId: id, inputs } = step
  const op = journeyOperation
  if (id === op.goto)
    return `await page.goto(new URL(${literal(inputs.url)}, baseUrl).href, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    await settle()`
  if (id === op.route) {
    const route = String(inputs.route).toLowerCase()
    return verify(route, 'The page address', `new URL(await currentUrl()).pathname === ${literal(route)}`)
  }
  const name = journeyContract(id)?.locator
  if (!name) throw new Error('Unsupported Journey operation.')
  const locator = locatorSource(inputs[name], target)
  if (changesPage.has(id)) return emitAction(step, locator, change, target)
  switch (id) {
    case op.wait:
      return verify(
        describe(inputs[name], String(inputs.state)),
        'The element',
        stateCheck(locator, String(inputs.state)),
      )
    case op.visible:
      return verify(describe(inputs[name], 'visible'), 'The element', one(locator, 'isVisible()'))
    case op.text:
      return textCheck(locator, inputs.text, true)
    case op.contains:
      return textCheck(locator, inputs.elementText, inputs.shouldContain)
    case op.equals:
      return verify(
        inputs.shouldEqual ? inputs.elementText : 'Any text except: ' + inputs.elementText,
        'The text',
        inputs.shouldEqual
          ? `await ${one(locator, 'textContent()')} === ${literal(inputs.elementText)} && await resultsChanged()`
          : `![null, '', ${literal(inputs.elementText)}].includes(await ${one(locator, 'textContent()')})`,
      )
    case op.value:
      return verify(
        inputs.value,
        'The field value',
        `await ${one(locator, 'inputValue()')} === ${literal(inputs.value)}`,
      )
    case op.enabled:
      return verify(
        inputs.expected ? 'Enabled' : 'Disabled',
        'The control',
        `await ${one(locator, 'isEnabled()')} === ${inputs.expected}`,
      )
    case op.count:
      return verify(
        inputs.expected,
        'The number of matching elements',
        `await ${locator}.count() === ${inputs.expected}`,
      )
    case op.orderedTexts:
      return verify(
        literal(inputs.expectedTexts),
        'The ordered list',
        `JSON.stringify(await ${locator}.allTextContents()) === ${literal(literal(inputs.expectedTexts))}`,
      )
    default:
      throw new Error('Unsupported Journey operation.')
  }
}

function textCheck(locator: string, expected: unknown, contains: unknown) {
  const read = `(await ${one(locator, 'textContent()')} ?? '')`
  return contains
    ? verify('Text containing: ' + expected, 'The text', `${read}.includes(${literal(expected)})`)
    : verify(
        'Text without: ' + expected,
        'The text',
        `(text => text !== '' && !text.includes(${literal(expected)}))(${read})`,
      )
}

function describe(value: unknown, state: string) {
  const exact = seleniumSelector(String(value))?.text
  return exact === undefined ? 'The approved element is ' + state : `“${exact}” is ${state}`
}

const seleniumPage = `const { Key } = runtimeRequire('selenium-webdriver')
  // The few page operations used below, with the same names as in Playwright.
  function queryElements(spec) {
    const roots = [document]
    const found = []
    for (let i = 0; i < roots.length; i++) {
      found.push(...roots[i].querySelectorAll(spec.css))
      for (const element of roots[i].querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot)
    }
    const clean = value => value.replace(/[\\u200b\\u00ad]/g, '').trim().replace(/\\s+/g, ' ')
    const ownTexts = element => {
      if (/^(?:SCRIPT|NOSCRIPT|STYLE)$/.test(element.nodeName) || document.head?.contains(element)) return []
      if (element instanceof HTMLInputElement && ['submit', 'button'].includes(element.type)) return [element.value]
      const texts = []
      let current = ''
      for (const child of element.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) current += child.nodeValue
        else if (child.nodeType !== Node.COMMENT_NODE) { texts.push(current); current = '' }
      }
      return [...texts, current].filter(Boolean)
    }
    const visible = element => {
      const style = getComputedStyle(element)
      if (style.display === 'contents')
        return Array.from(element.childNodes).some(child => {
          if (child.nodeType === Node.ELEMENT_NODE) return visible(child)
          if (child.nodeType !== Node.TEXT_NODE) return false
          const range = document.createRange()
          range.selectNode(child)
          const box = range.getBoundingClientRect()
          return box.width > 0 && box.height > 0
        })
      const box = element.getBoundingClientRect()
      return element.checkVisibility() && style.visibility === 'visible' && box.width > 0 && box.height > 0
    }
    const matches = found.filter(element => (!spec.visible || visible(element)) &&
      (spec.text === undefined || ownTexts(element).some(value => clean(value) === clean(spec.text))))
    if (spec.read === 'count') return matches.length
    if (spec.read === 'texts') return matches.map(element => element.textContent ?? '')
    if (spec.read === 'elements') return matches
    if (matches.length !== 1) throw new Error('cardinality')
    const [element] = matches
    if (spec.read === 'visible') return visible(element)
    if (spec.read === 'text') return element.textContent
    if (spec.read === 'enabled')
      return !element.matches(':disabled') && element.closest('[aria-disabled]')?.getAttribute('aria-disabled') !== 'true'
    if (!('value' in element)) throw new Error('unsupported field')
    return element.value
  }
  const page = {
    goto: address => driver.get(address),
    evaluate: work => driver.executeAsyncScript(
      'const done = arguments[arguments.length - 1]; Promise.resolve((' + work + ')()).then(done, () => done(false))'),
    locator(spec) {
      const read = kind => driver.executeScript(queryElements, { ...spec, read: kind })
      const act = async (work, timeout) => {
        const deadline = Date.now() + timeout
        for (;;) {
          try {
            const elements = await read('elements')
            if (elements.length !== 1 || !(await read('visible')) || !(await read('enabled'))) throw new Error('not ready')
            return await work(elements[0])
          } catch (error) {
            if (Date.now() >= deadline) throw error
            await pause(100)
          }
        }
      }
      const replace = async (element, value) => {
        const filled = await driver.executeScript(function (field) {
          if (field.readOnly || !('value' in field)) throw new Error('not editable')
          field.focus()
          field.select?.()
          return field.value !== ''
        }, element)
        if (filled) await element.sendKeys(Key.BACK_SPACE)
        if (value) await element.sendKeys(value)
      }
      const keys = { Backspace: 'BACK_SPACE', PageUp: 'PAGE_UP', PageDown: 'PAGE_DOWN' }
      return {
        count: () => read('count'),
        allTextContents: () => read('texts'),
        isVisible: () => read('visible'),
        isHidden: async () => !(await read('visible')),
        textContent: () => read('text'),
        inputValue: () => read('value'),
        isEnabled: () => read('enabled'),
        click: ({ timeout }) => act(element => element.click(), timeout),
        fill: (value, { timeout }) => act(element => replace(element, value), timeout),
        clear: ({ timeout }) => act(element => replace(element, ''), timeout),
        press: (key, { timeout }) => act(element =>
          element.sendKeys(key.length === 1 ? key : Key[keys[key] ?? key.replace(/^Arrow/, 'Arrow_').toUpperCase()]), timeout),
      }
    },
  }
  `

const resultItems =
  ':is(article, [role="article"], [role="listitem"], li, a[href]):not(header *, nav *, footer *, [role="banner"] *):visible'

export function journeyRuntime(target: NativeTarget) {
  return `const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  ${target === 'selenium' ? seleniumPage : 'page.setDefaultTimeout(timeoutMs)\n  '}let earlierResults
  // Wait until the address and the page stop changing, so scripts have attached before the next action.
  async function settle() {
    const deadline = Date.now() + timeoutMs
    let address
    let since = Date.now()
    while (Date.now() < deadline) {
      await pause(50)
      const current = await currentUrl()
      if (current !== address) { address = current; since = Date.now(); continue }
      if (Date.now() - since < 500) continue
      const quiet = await page.evaluate(() => new Promise(resolve => {
        const finish = value => { observer.disconnect(); clearTimeout(idle); clearTimeout(limit); resolve(value) }
        const observer = new MutationObserver(() => { clearTimeout(idle); idle = setTimeout(() => finish(true), 300) })
        let idle = setTimeout(() => finish(true), 300)
        const limit = setTimeout(() => finish(false), 3000)
        observer.observe(document, { subtree: true, childList: true, attributes: true })
      })).catch(() => false)
      if (quiet) return
    }
  }
  async function single(locator) {
    if (await locator.count() !== 1) throw new Error('cardinality')
    return locator
  }
  // Retry a check until the page satisfies it or the time limit passes.
  async function verify(expected, subject, check) {
    const deadline = Date.now() + timeoutMs
    let observed
    do {
      try {
        if (await check()) return { status: 'PASSED', expected, observed: subject + ' matched the approved expectation.' }
        observed = subject + ' did not match the approved expectation.'
      } catch {
        observed = 'The approved element was not found exactly once, or could not be read.'
      }
      await pause(100)
    } while (Date.now() < deadline)
    return { status: 'FAILED', expected, observed }
  }
  const visibleResults = () => ${locatorSource(resultItems, target)}.count()
  // Text that was already on the page proves an action only when the action also narrowed the visible results.
  async function rememberResults(locator, text) {
    const shown = await locator.count() === 1 && await locator.isVisible() && await locator.textContent() === text
    earlierResults = shown ? { address: await currentUrl(), count: await visibleResults() } : undefined
  }
  async function resultsChanged() {
    if (!earlierResults || await currentUrl() !== earlierResults.address) return true
    const count = await visibleResults()
    return count > 0 && count < earlierResults.count
  }
  `
}
