import { z } from 'zod'
// Preparation consumes the existing canonical operation metadata only. Artifact
// JavaScript imports no legacy runtime module, world object or dispatcher.
import catalog from '../../../packages/cucumber-runtime/src/operations/definitions.json' with { type: 'json' }

export type PlaywrightNativeFunction = {
  name: string
  body: string
  mutates?: boolean
  returnsPage?: boolean
}

const action = (name: string, body: string, mutates = false, returnsPage = false): PlaywrightNativeFunction => ({
  name,
  body,
  ...(mutates ? { mutates: true } : {}),
  ...(returnsPage ? { returnsPage: true } : {}),
})
const locator = 'page.locator(input.elementName)'
const origin =
  "if (new URL(page.url()).origin !== new URL(baseURL).origin) throw Error('The current page is outside the selected environment.')"

// The named functions directly use Playwright public native APIs. Canonical
// parameters/cardinality come from reviewed metadata, not a runtime registry.
export const expandedPlaywrightFunctions: Record<string, PlaywrightNativeFunction> = {
  'browser.navigation.go.back': action('goBack', "await page.goBack({ waitUntil: 'domcontentloaded' })"),
  'browser.browser.state.go.forward': action('goForward', "await page.goForward({ waitUntil: 'domcontentloaded' })"),
  'browser.browser.assertion.assert.full.url': action('checkFullURL', 'await expect(page).toHaveURL(input.expected)'),
  'browser.browser.assertion.assert.url.contains': action(
    'checkURLContains',
    'expect(page.url()).toContain(input.expected)',
  ),
  'browser.viewport.set': action(
    'setViewport',
    'await page.setViewportSize({ width: input.width, height: input.height })',
  ),
  'browser.click.double.click': action('doubleClick', `await ${locator}.dblclick()`, true),
  'browser.click.right.click': action('rightClick', `await ${locator}.click({ button: 'right' })`, true),
  'browser.forms.choose.radio.control': action('chooseRadio', `await ${locator}.check()`, true),
  'browser.forms.fill.date.input': action('fillDate', `await ${locator}.fill(input.value)`, true),
  'browser.forms.fill.content.editable.element': action('fillEditable', `await ${locator}.fill(input.value)`, true),
  'browser.forms.select.dropdown.option.by.index': action(
    'selectIndex',
    `await ${locator}.selectOption({ index: input.index })`,
    true,
  ),
  'browser.forms.select.dropdown.option.by.label': action(
    'selectLabel',
    `await ${locator}.selectOption({ label: input.label })`,
    true,
  ),
  'browser.forms.select.dropdown.option.by.value': action(
    'selectValue',
    `await ${locator}.selectOption({ value: input.value })`,
    true,
  ),
  'browser.input.select.dropdown.option': action(
    'selectOption',
    `await ${locator}.selectOption(input.optionName)`,
    true,
  ),
  'browser.input.check': action('checkControl', `await ${locator}.check()`, true),
  'browser.input.uncheck': action('uncheckControl', `await ${locator}.uncheck()`, true),
  'browser.keyboard.focus': action('focusControl', 'await page.locator(input.target).focus()', true),
  'browser.keyboard.press': action('pressKeyboard', 'await page.keyboard.press(input.key)', true),
  'browser.keyboard.hold.keyboard.key.down': action('holdKey', 'await page.keyboard.down(input.key)', true),
  'browser.keyboard.release.keyboard.key': action('releaseKey', 'await page.keyboard.up(input.key)', true),
  'browser.keyboard.type.text.sequentially': action(
    'typeSequentially',
    `await ${locator}.pressSequentially(input.value, { delay: input.delay })`,
    true,
  ),
  'browser.hover.hover': action('hoverElement', `await ${locator}.hover()`, true),
  'browser.pointer.blur.element': action('blurElement', `await ${locator}.blur()`, true),
  'browser.pointer.click.element.coordinates': action(
    'clickElementPosition',
    `await ${locator}.click({ position: { x: input.x, y: input.y } })`,
    true,
  ),
  'browser.pointer.click.page.coordinates': action(
    'clickPagePosition',
    'await page.mouse.click(input.x, input.y)',
    true,
  ),
  'browser.pointer.drag.element.to.element': action(
    'dragToElement',
    'await page.locator(input.sourceName).dragTo(page.locator(input.targetName))',
    true,
  ),
  'browser.pointer.force.click.element': action('forceClick', `await ${locator}.click({ force: true })`, true),
  'browser.pointer.scroll.element.into.view': action(
    'scrollIntoView',
    `await ${locator}.scrollIntoViewIfNeeded()`,
    true,
  ),
  'browser.pointer.scroll.page.by.offset': action('scrollPage', 'await page.mouse.wheel(input.x, input.y)', true),
  'browser.active.state.assertion.assert.element.active': action(
    'checkActive',
    `expect(await ${locator}.isEnabled()).toBe(input.isActive)`,
  ),
  'browser.assertions.checked': action(
    'checkChecked',
    'expect(await page.locator(input.target).isChecked()).toBe(input.checked)',
  ),
  'browser.assertions.hidden': action(
    'checkHidden',
    'expect(await page.locator(input.target).isVisible()).toBe(false)',
  ),
  'browser.assertions.visibility': action(
    'checkVisibility',
    `expect(await ${locator}.isVisible()).toBe(input.isVisible)`,
  ),
  'browser.assertions.no-horizontal-overflow': action(
    'checkNoHorizontalOverflow',
    'expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)',
  ),
  'browser.element.property.assertion.assert.element.attribute': action(
    'checkAttribute',
    `expect((await ${locator}.getAttribute(input.attribute)) ?? '').toBe(input.expected)`,
  ),
  'browser.element.property.assertion.assert.element.class': action(
    'checkClass',
    `const classes = ((await ${locator}.getAttribute('class')) ?? '').split(/\\s+/); expect(classes.includes(input.className)).toBe(input.shouldHave)`,
  ),
  'browser.element.property.assertion.assert.element.css.property': action(
    'checkCSS',
    `expect(await ${locator}.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), input.property)).toBe(input.expected)`,
  ),
  'browser.element.property.assertion.assert.element.bounding.box': action(
    'checkBoundingBox',
    `const box = await ${locator}.boundingBox(); if (!box) throw Error('Element does not have a bounding box.'); expect({ x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }).toEqual({ x: input.x, y: input.y, width: input.width, height: input.height })`,
  ),
  'browser.element.state.assertion.assert.element.attached': action(
    'checkAttached',
    `expect((await ${locator}.count()) > 0).toBe(input.expected)`,
  ),
  'browser.element.state.assertion.assert.element.editable': action(
    'checkEditable',
    `expect(await ${locator}.isEditable()).toBe(input.expected)`,
  ),
  'browser.element.state.assertion.assert.element.focused': action(
    'checkFocused',
    `expect(await ${locator}.evaluate(element => element === document.activeElement)).toBe(input.expected)`,
  ),
  'browser.element.state.assertion.assert.element.empty': action(
    'checkEmpty',
    `const value = await ${locator}.evaluate(element => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement ? element.value : element.textContent ?? ''); expect(value.length === 0).toBe(input.expected)`,
  ),
  'browser.browser.state.clear.browser.cookies': action(
    'clearCookies',
    `${origin}; await page.context().clearCookies()`,
    true,
  ),
  'browser.browser.state.set.browser.cookie': action(
    'setCookie',
    `${origin}; await page.context().addCookies([{ name: input.name, value: input.value, url: page.url() }])`,
    true,
  ),
  // Avoid leaking observed cookie or storage values into assertion diagnostics.
  'browser.browser.assertion.assert.browser.cookie': action(
    'checkCookie',
    `${origin}; const cookies = await page.context().cookies(page.url()); expect((cookies.find(cookie => cookie.name === input.name)?.value ?? '') === input.expected).toBe(true)`,
  ),
  'browser.browser.state.clear.web.storage': action(
    'clearWebStorage',
    `${origin}; await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })`,
    true,
  ),
  'browser.browser.state.set.local.storage.value': action(
    'setLocalStorage',
    `${origin}; await page.evaluate(([key,value]) => localStorage.setItem(key,value), [input.key,input.value])`,
    true,
  ),
  'browser.browser.state.set.session.storage.value': action(
    'setSessionStorage',
    `${origin}; await page.evaluate(([key,value]) => sessionStorage.setItem(key,value), [input.key,input.value])`,
    true,
  ),
  'browser.browser.assertion.assert.local.storage.value': action(
    'checkLocalStorage',
    `${origin}; expect(await page.evaluate(([key,expected]) => (localStorage.getItem(key) ?? '') === expected, [input.key,input.expected])).toBe(true)`,
  ),
  'browser.browser.assertion.assert.session.storage.value': action(
    'checkSessionStorage',
    `${origin}; expect(await page.evaluate(([key,expected]) => (sessionStorage.getItem(key) ?? '') === expected, [input.key,input.expected])).toBe(true)`,
  ),
  'browser.synchronization.wait.for.url': action(
    'waitForURL',
    'await page.waitForURL(url => url.toString().includes(input.expected))',
  ),
  'browser.synchronization.wait.for.load.state': action('waitForLoad', 'await page.waitForLoadState(input.state)'),
  'browser.synchronization.wait.for.element.text': action(
    'waitForText',
    `await ${locator}.filter({ hasText: input.expectedText }).waitFor({ state: 'visible' })`,
  ),
  'browser.synchronization.wait.for.input.value': action(
    'waitForInputValue',
    `await ${locator}.evaluate((element, value) => new Promise((resolve, reject) => { const deadline = Date.now() + 10000; const timer = setInterval(() => { if (element.value === value) { clearInterval(timer); resolve() } else if (Date.now() >= deadline) { clearInterval(timer); reject(Error('Input value did not become the reviewed value.')) } }, 50) }), input.expectedValue)`,
  ),
  'browser.synchronization.wait.for.request': action(
    'waitForRequest',
    'await page.waitForRequest(request => request.url().includes(input.urlPart))',
  ),
  'browser.synchronization.wait.for.response': action(
    'waitForResponse',
    'await page.waitForResponse(response => response.url().includes(input.urlPart) && response.status() === input.status)',
  ),
  'browser.wait.wait.for.element': action('waitForVisible', `await ${locator}.waitFor({ state: 'visible' })`),
  'browser.wait.wait.for.element.to.disappear': action(
    'waitForDisappear',
    `await ${locator}.waitFor({ state: 'hidden' })`,
  ),
  'browser.waits.page-ready': action('waitForPageReady', "await page.waitForLoadState('domcontentloaded')"),
  'browser.waits.duration': action('waitSeconds', 'await page.waitForTimeout(input.duration * 1000)'),
  'browser.waits.timeout': action('waitMilliseconds', 'await page.waitForTimeout(input.timeout)'),
  'browser.wait.wait.for.url.route': action(
    'waitForRoute',
    'await page.waitForURL(url => url.pathname === input.route || url.pathname.endsWith(input.route))',
  ),
  'browser.tabs.frames.dialogs.switch.browser.tab': action(
    'switchTab',
    "const target = page.context().pages()[input.index]; if (!target) throw Error('Browser tab index does not exist.'); await target.bringToFront(); return target",
    false,
    true,
  ),
  'browser.tabs.frames.dialogs.close.current.browser.tab': action(
    'closeCurrentTab',
    "const context = page.context(); await page.close(); const target = context.pages().at(-1); if (!target) throw Error('No browser tabs remain.'); await target.bringToFront(); return target",
    true,
    true,
  ),
  'browser.tabs.frames.dialogs.click.and.switch.to.popup': action(
    'openPopup',
    `const [popup] = await Promise.all([page.waitForEvent('popup'), ${locator}.click()]); await popup.waitForLoadState('domcontentloaded'); return popup`,
    true,
    true,
  ),
  'browser.tabs.frames.dialogs.click.element.inside.frame': action(
    'clickFrameElement',
    'await page.frameLocator(input.frameName).locator(input.elementName).click()',
    true,
  ),
  'browser.tabs.frames.dialogs.fill.element.inside.frame': action(
    'fillFrameElement',
    'await page.frameLocator(input.frameName).locator(input.elementName).fill(input.value)',
    true,
  ),
}

const catalogById = new Map(catalog.map(row => [row.id, row]))
const finite = z.number().finite()
const nonnegativeInt = finite.int().min(0).max(100_000)
const positiveInt = finite.int().min(1).max(16_384)
const bounds: Record<string, Record<string, z.ZodType>> = {
  // The literal URL is reviewed executable source: refuse credentials and unreviewed
  // query/fragment payloads. This assertion does not navigate or expand network authority.
  'browser.browser.assertion.assert.full.url': {
    expected: z
      .string()
      .max(2000)
      .refine(value => {
        try {
          const url = new URL(value)
          return (
            ['http:', 'https:'].includes(url.protocol) &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash &&
            url.href === value
          )
        } catch {
          return false
        }
      }),
  },

  'browser.viewport.set': { width: positiveInt, height: positiveInt },
  'browser.forms.select.dropdown.option.by.index': { index: nonnegativeInt },
  'browser.tabs.frames.dialogs.switch.browser.tab': { index: nonnegativeInt },
  'browser.keyboard.type.text.sequentially': { delay: finite.min(0).max(5000) },
  'browser.synchronization.wait.for.load.state': { state: z.enum(['load', 'domcontentloaded', 'networkidle']) },
  'browser.synchronization.wait.for.response': { status: finite.int().min(100).max(599) },
  'browser.waits.duration': { duration: finite.min(0).max(300) },
  'browser.waits.timeout': { timeout: finite.min(0).max(300_000) },
}

export function validateExpandedPlaywrightInputs(operationId: string, input: unknown) {
  if (!Object.hasOwn(expandedPlaywrightFunctions, operationId)) throw Error('Unknown expanded Playwright operation.')
  return validateNativeCatalogInputs(operationId, input)
}

export function validateNativeCatalogInputs(operationId: string, input: unknown) {
  const definition = catalogById.get(operationId)
  if (
    !definition ||
    definition.version !== '1' ||
    definition.handler.id !== operationId ||
    definition.handler.version !== '1'
  )
    throw Error('Expanded native Action has no exact current canonical operation contract.')
  const shape: Record<string, z.ZodType> = {}
  for (const parameter of definition.inputs) {
    const base =
      bounds[operationId]?.[parameter.name] ??
      (parameter.type === 'locator'
        ? z.string().min(1).max(2000)
        : parameter.type === 'string'
          ? z.string().max(2000)
          : parameter.type === 'boolean'
            ? z.boolean()
            : parameter.type === 'number'
              ? finite
              : undefined)
    if (!base) throw Error('Expanded native Action input type is unsupported.')
    shape[parameter.name] = parameter.required ? base : base.optional()
  }
  return z.object(shape).strict().parse(input)
}
