import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { expect } from '@playwright/test'
import type { Dialog, Download, Page, Response } from 'playwright'

/**
 * Carries out what an action asks of the page. The action runs in a process that has no browser and no Playwright
 * page, so this list is the whole of what untried code can do. Nothing here takes a file path, opens a browser,
 * reads cookies or sends a request that doesn't come from the page itself.
 */
type Target = { root: string; chain: [string, unknown[]][] }
export type ActionPageCall = {
  id: number
  target: Target
  method: string
  args: unknown[]
  expect?: { negated?: boolean; message?: string; timeout?: number }
}
type HandleKind = 'page' | 'dialog' | 'download' | 'response'
export type ActionPageReply = {
  value?: unknown
  handle?: { kind: HandleKind; root: string; facts?: Record<string, unknown> }
}
type PageEvent = 'dialog' | 'download' | 'popup'
type Callable = Record<string, (...args: unknown[]) => unknown>
type Built = { kind: 'page' | 'locator' | 'frame' | 'keyboard' | 'mouse' | 'dialog' | 'download'; object: unknown }

const words = (text: string) => new Set(text.trim().split(/\s+/))
const locatorBuilders = 'getByAltText getByLabel getByPlaceholder getByRole getByTestId getByText getByTitle locator'

/** What each kind of object can build next, and the kind that comes out. */
const builders: Record<string, Record<string, Built['kind']>> = {
  page: {
    ...Object.fromEntries([...words(locatorBuilders)].map(name => [name, 'locator' as const])),
    frameLocator: 'frame',
    keyboard: 'keyboard',
    mouse: 'mouse',
  },
  locator: {
    ...Object.fromEntries(
      [...words(`${locatorBuilders} and filter first last nth or`)].map(n => [n, 'locator' as const]),
    ),
    contentFrame: 'frame',
    frameLocator: 'frame',
  },
  frame: {
    ...Object.fromEntries([...words(`${locatorBuilders} owner`)].map(name => [name, 'locator' as const])),
    ...Object.fromEntries([...words('first frameLocator last nth')].map(name => [name, 'frame' as const])),
  },
}
const calls: Record<Built['kind'], Set<string>> = {
  page: words(
    'bringToFront close content evaluate goBack goForward goto reload setViewportSize title waitForLoadState waitForTimeout waitForURL',
  ),
  locator: words(`allInnerTexts allTextContents ariaSnapshot blur boundingBox check clear click count dblclick
    dispatchEvent dragTo evaluate evaluateAll fill focus getAttribute hover innerHTML innerText inputValue isChecked
    isDisabled isEditable isEnabled isHidden isVisible press pressSequentially scrollIntoViewIfNeeded selectOption
    selectText setChecked setInputFiles tap textContent uncheck waitFor`),
  frame: new Set(),
  keyboard: words('down insertText press type up'),
  mouse: words('click dblclick down move up wheel'),
  dialog: words('accept dismiss'),
  download: words('cancel delete failure'),
}
const matchers = words(`toBeAttached toBeChecked toBeDisabled toBeEditable toBeEmpty toBeEnabled toBeFocused toBeHidden
  toBeInViewport toBeVisible toContainClass toContainText toHaveAccessibleDescription toHaveAccessibleErrorMessage
  toHaveAccessibleName toHaveAttribute toHaveClass toHaveCount toHaveCSS toHaveId toHaveJSProperty toHaveRole
  toHaveText toHaveTitle toHaveURL toHaveValue toHaveValues`)
const events = words('dialog download popup')
const navigations = words('page.goto page.reload page.goBack page.goForward')
const MAX_DEPTH = 12

const unavailable = (kind: string, name: string) => new Error(`${kind}.${name} isn’t available in an action.`)

/** Playwright sends a function to the page as its text. This one only carries that text: it never runs here. */
function pageFunction(source: string) {
  const carrier = () => undefined
  carrier.toString = () => source
  return carrier
}

function uploads(value: unknown) {
  const files = Array.isArray(value) ? value : [value]
  return files.map(file => {
    const { name, mimeType, buffer } = (file ?? {}) as Record<string, unknown>
    if (typeof name !== 'string' || !(buffer instanceof Uint8Array))
      throw new Error('An action can’t read files from this computer. Give setInputFiles a name, mimeType and buffer.')
    return {
      name: path.basename(name),
      mimeType: typeof mimeType === 'string' ? mimeType : 'application/octet-stream',
      buffer: Buffer.from(buffer),
    }
  })
}

export class ActionPageBridge {
  private readonly pages = new Map<string, Page>()
  private readonly roots = new WeakMap<Page, string>()
  private readonly others = new Map<string, Built>()
  private sequence = 0
  readonly firstRoot = 'page:1'

  constructor(
    page: Page,
    private readonly baseUrl: string,
    private readonly notify: (message: Record<string, unknown>) => void,
  ) {
    this.addPage(page)
  }

  private addPage(page: Page) {
    const known = this.roots.get(page)
    if (known) return known
    const root = `page:${++this.sequence}`
    this.pages.set(root, page)
    this.roots.set(page, root)
    const tell = () => this.notify({ type: 'url', root, url: page.url() })
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) tell()
    })
    if (root !== this.firstRoot) tell()
    return root
  }

  private addOther(kind: 'dialog' | 'download', object: unknown) {
    const root = `${kind}:${++this.sequence}`
    this.others.set(root, { kind, object })
    return root
  }

  private eventReply(event: PageEvent, value: unknown): ActionPageReply {
    if (event === 'popup') return { handle: { kind: 'page', root: this.addPage(value as Page) } }
    if (event === 'dialog') {
      const dialog = value as Dialog
      const facts = { defaultValue: dialog.defaultValue(), message: dialog.message(), type: dialog.type() }
      return { handle: { kind: 'dialog', root: this.addOther('dialog', dialog), facts } }
    }
    const download = value as Download
    const facts = { suggestedFilename: download.suggestedFilename(), url: download.url() }
    return { handle: { kind: 'download', root: this.addOther('download', download), facts } }
  }

  private read(value: unknown, depth = 0): unknown {
    if (depth > MAX_DEPTH) throw new Error('That value is nested too deeply to send to the page.')
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(item => this.read(item, depth + 1))
    const item = value as Record<string, unknown>
    if (item.$ === 'handle') return this.build(item.target as Target).object
    if (item.$ === 'function') return pageFunction(String(item.source))
    if (item.$ === 'regexp') return new RegExp(String(item.source), String(item.flags))
    if (item.$ === 'bytes') return item.bytes
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, this.read(entry, depth + 1)]))
  }

  private readArgs(args: unknown[]) {
    return args.map(arg => this.read(arg))
  }

  private build({ root, chain }: Target): Built {
    const page = this.pages.get(root)
    let built: Built | undefined = page ? { kind: 'page', object: page } : this.others.get(root)
    if (!built) throw new Error('The action used a page that is no longer open.')
    for (const [name, args] of chain) {
      const available: Record<string, Built['kind']> | undefined = builders[built.kind]
      if (!available || !Object.hasOwn(available, name)) throw unavailable(built.kind, name)
      const parent = built.object as Callable
      const kind: Built['kind'] = available[name]!
      const object: unknown =
        kind === 'keyboard' || kind === 'mouse' ? parent[name] : parent[name]!(...this.readArgs(args))
      built = { kind, object }
    }
    return built
  }

  private address(value: unknown) {
    const url = typeof value === 'string' ? URL.parse(value, this.baseUrl) : null
    if (!url || !['http:', 'https:'].includes(url.protocol))
      throw new Error('An action can only open web addresses that start with http or https.')
    return url.href
  }

  private listen(page: Page, method: 'on' | 'once', [event, listener]: unknown[]) {
    if (typeof event !== 'string' || !events.has(event)) throw unavailable('page', `${method}("${String(event)}")`)
    page[method](event as 'popup', value => {
      this.notify({ type: 'event', listener, ...this.eventReply(event as PageEvent, value) })
    })
    return {}
  }

  private async waitForEvent(page: Page, [event, options]: unknown[]) {
    if (typeof event !== 'string' || !events.has(event)) throw unavailable('page', `waitForEvent("${String(event)}")`)
    const timeout = (options as { timeout?: number } | undefined)?.timeout
    return this.eventReply(event as PageEvent, await page.waitForEvent(event as 'popup', { timeout }))
  }

  private async match(object: unknown, call: ActionPageCall) {
    if (!matchers.has(call.method)) throw unavailable('expect', call.method)
    const settings = call.expect ?? {}
    const base = settings.timeout === undefined ? expect : expect.configure({ timeout: settings.timeout })
    const assertion = base(object as Page, settings.message)
    const side = (settings.negated ? assertion.not : assertion) as unknown as Callable
    await side[call.method]!(...this.readArgs(call.args))
    return {}
  }

  private response(value: Response | null): ActionPageReply {
    if (!value) return { value: null }
    const facts = { ok: value.ok(), status: value.status(), statusText: value.statusText(), url: value.url() }
    return { handle: { kind: 'response', root: 'response', facts } }
  }

  /** Listening on a page, which needs more than passing the call on. */
  private event(page: Page, call: ActionPageCall) {
    if (call.method === 'on' || call.method === 'once') return this.listen(page, call.method, call.args)
    if (call.method === 'waitForEvent') return this.waitForEvent(page, this.readArgs(call.args))
    return null
  }

  private checkedArgs(name: string, call: ActionPageCall) {
    const [first, ...rest] = this.readArgs(call.args)
    if (name === 'page.goto') return [this.address(first), ...rest]
    if (name === 'locator.setInputFiles') return [uploads(first), ...rest]
    if (name === 'page.waitForURL' && typeof first === 'function')
      throw new Error('Give waitForURL a web address or a pattern, not a function.')
    return call.args.length ? [first, ...rest] : []
  }

  /** Starts the call before it first waits, so an action can wait for a popup and then click. */
  async run(call: ActionPageCall): Promise<ActionPageReply> {
    const { kind, object } = this.build(call.target)
    if (call.expect) return this.match(object, call)
    const event = kind === 'page' ? this.event(object as Page, call) : null
    if (event) return event
    if (!calls[kind].has(call.method)) throw unavailable(kind, call.method)
    const name = `${kind}.${call.method}`
    const value = await (object as Callable)[call.method]!(...this.checkedArgs(name, call))
    return navigations.has(name) ? this.response(value as Response | null) : { value }
  }
}

export function actionCallError(error: unknown) {
  return stripVTControlCharacters(error instanceof Error ? error.message : String(error)).slice(0, 4_000)
}
