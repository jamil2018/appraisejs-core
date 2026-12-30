// Runs one action example. The app starts this file in a separate Node process that cannot read other files, write
// files, start programs or build code from strings, and that gets no environment variables. The browser stays in the
// app: this file only holds stand-ins for the page and its locators, and the app decides which calls it carries out.
import { createRequire } from 'node:module'

const send = process.send.bind(process)
const pending = new Map()
const listeners = new Map()
const pageUrls = new Map()
let sequence = 0

const locatorBuilders = [
  'getByAltText',
  'getByLabel',
  'getByPlaceholder',
  'getByRole',
  'getByTestId',
  'getByText',
  'getByTitle',
  'locator',
]
const quietNames = new Set(['then', 'toJSON', 'constructor', 'asymmetricMatch', 'nodeType', 'tagName', 'inspect'])

/** Which stand-in objects refer to something in the app's browser, and to what. */
const handles = new WeakMap()

const isObject = value => value !== null && typeof value === 'object'
const handleOf = value => (isObject(value) ? handles.get(value) : undefined)
const refuse = () => {
  throw new Error('That value can’t be sent to the page.')
}

/** How each kind of value travels to the app. The first match wins. */
const conversions = [
  [handleOf, value => ({ $: 'handle', target: handles.get(value) })],
  [value => typeof value === 'function', value => ({ $: 'function', source: String(value) })],
  [value => value instanceof RegExp, value => ({ $: 'regexp', source: value.source, flags: value.flags })],
  [value => value instanceof Uint8Array, value => ({ $: 'bytes', bytes: value })],
  [value => value instanceof Date, value => value.toISOString()],
  [Array.isArray, value => value.map(wire)],
  [isObject, value => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, wire(item)]))],
  [value => ['symbol', 'bigint'].includes(typeof value), refuse],
  [() => true, value => value],
]
function wire(value) {
  return conversions.find(([matches]) => matches(value))[1](value)
}

// The stack is taken when the call is made, so a failure points at the line in the action and not at this file.
function call(target, method, args, options) {
  const failure = new Error()
  const id = ++sequence
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, failure })
    send({ type: 'call', id, target, method, args: args.map(wire), ...options })
  })
}

function strict(name, members) {
  return new Proxy(members, {
    get(target, key) {
      if (typeof key === 'symbol' || Object.hasOwn(target, key) || quietNames.has(key)) return target[key]
      throw new Error(`${name}.${key} isn’t available in an action.`)
    },
  })
}

const remote = (target, method) => ({ [method]: (...args) => call(target, method, args) })
const remotes = (target, methods) => Object.assign({}, ...methods.map(method => remote(target, method)))
const extend = (target, method, args) => ({ root: target.root, chain: [...target.chain, [method, args.map(wire)]] })
const register = (target, proxy) => {
  handles.set(proxy, target)
  return proxy
}

function builders(target, names, make) {
  return Object.fromEntries(names.map(name => [name, (...args) => make(extend(target, name, args))]))
}

const locatorCalls = [
  'allInnerTexts',
  'allTextContents',
  'ariaSnapshot',
  'blur',
  'boundingBox',
  'check',
  'clear',
  'click',
  'count',
  'dblclick',
  'dispatchEvent',
  'dragTo',
  'evaluate',
  'evaluateAll',
  'fill',
  'focus',
  'getAttribute',
  'hover',
  'innerHTML',
  'innerText',
  'inputValue',
  'isChecked',
  'isDisabled',
  'isEditable',
  'isEnabled',
  'isHidden',
  'isVisible',
  'press',
  'pressSequentially',
  'scrollIntoViewIfNeeded',
  'selectOption',
  'selectText',
  'setChecked',
  'setInputFiles',
  'tap',
  'textContent',
  'uncheck',
  'waitFor',
]

function locatorHandle(target) {
  const locator = strict('locator', {
    ...builders(target, [...locatorBuilders, 'and', 'filter', 'first', 'last', 'nth', 'or'], locatorHandle),
    ...builders(target, ['contentFrame', 'frameLocator'], frameHandle),
    ...remotes(target, locatorCalls),
    all: async () => {
      const count = await call(target, 'count', [])
      return Array.from({ length: count }, (_, index) => locatorHandle(extend(target, 'nth', [index])))
    },
    page: () => pageHandle(target.root),
  })
  return register(target, locator)
}

function frameHandle(target) {
  return register(
    target,
    strict('frame', {
      ...builders(target, [...locatorBuilders, 'owner'], locatorHandle),
      ...builders(target, ['first', 'frameLocator', 'last', 'nth'], frameHandle),
    }),
  )
}

const pages = new Map()
function pageHandle(root) {
  const existing = pages.get(root)
  if (existing) return existing
  const target = { root, chain: [] }
  const listen = method => (event, listener) => {
    const id = ++sequence
    listeners.set(id, listener)
    call(target, method, [event, id]).catch(fail)
    return page
  }
  const page = strict('page', {
    ...builders(target, locatorBuilders, locatorHandle),
    ...builders(target, ['frameLocator'], frameHandle),
    ...remotes(target, [
      'bringToFront',
      'close',
      'content',
      'evaluate',
      'goBack',
      'goForward',
      'goto',
      'reload',
      'setViewportSize',
      'title',
      'waitForEvent',
      'waitForLoadState',
      'waitForTimeout',
      'waitForURL',
    ]),
    keyboard: strict(
      'page.keyboard',
      remotes(extend(target, 'keyboard', []), ['down', 'insertText', 'press', 'type', 'up']),
    ),
    mouse: strict(
      'page.mouse',
      remotes(extend(target, 'mouse', []), ['click', 'dblclick', 'down', 'move', 'up', 'wheel']),
    ),
    on: listen('on'),
    once: listen('once'),
    url: () => pageUrls.get(root) ?? 'about:blank',
  })
  pages.set(root, page)
  return register(target, page)
}

const reading = facts => Object.fromEntries(Object.entries(facts).map(([name, value]) => [name, () => value]))

/** Turns what the app sent back into the object the action expects. */
function received({ value, handle }) {
  if (!handle) return value
  if (handle.kind === 'page') return pageHandle(handle.root)
  const methods = { dialog: ['accept', 'dismiss'], download: ['cancel', 'delete', 'failure'], response: [] }[
    handle.kind
  ]
  return strict(handle.kind, { ...reading(handle.facts), ...remotes({ root: handle.root, chain: [] }, methods) })
}

function remoteMatchers(target, settings, negated) {
  return new Proxy(
    {},
    {
      get(_, name) {
        if (name === 'not') return remoteMatchers(target, settings, !negated)
        if (typeof name === 'symbol' || name === 'then') return undefined
        return (...args) => call(target, name, args, { expect: { ...settings, negated } })
      },
    },
  )
}

const messageText = message => (typeof message === 'string' ? message : message?.message)
const defined = values => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))

function actionExpect(real, settings = {}) {
  return new Proxy(real, {
    apply: (target, self, [actual, message]) => {
      const handle = handleOf(actual)
      if (!handle) return Reflect.apply(target, self, [actual, message])
      return remoteMatchers(handle, { ...settings, ...defined({ message: messageText(message) }) }, false)
    },
    get: (target, name) => {
      if (name === 'soft') return actionExpect(target.soft, settings)
      if (name === 'configure')
        return ({ timeout, message, ...others }) =>
          actionExpect(target.configure({ ...others, ...defined({ timeout, message }) }), {
            ...settings,
            ...defined({ timeout, message }),
          })
      return target[name]
    },
  })
}

let finished = false
function finish(report) {
  if (finished) return
  finished = true
  try {
    send({ type: 'done', ...report })
  } catch {
    send({ type: 'done', ok: false, error: 'The action returned something that can’t be saved as an output.' })
  }
}
function fail(error) {
  const known = error instanceof Error
  finish({ ok: false, error: known ? error.message : String(error), stack: known ? String(error.stack) : '' })
}

let logged = 0
function logText(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}
function log(...values) {
  if (logged >= 4_000) return
  const text = values.map(logText).join(' ').slice(0, 1_000)
  logged += text.length
  send({ type: 'log', text })
}

function pageContext({ root, url, baseUrl, selectors }) {
  pageUrls.set(root, url)
  const page = pageHandle(root)
  const resolveLocator = reference => {
    if (!Object.hasOwn(selectors, reference)) throw new Error(`Locator “${reference}” isn’t saved in this project.`)
    return page.locator(selectors[reference])
  }
  return { page, world: { page }, baseUrl, resolveLocator }
}

async function loadHandler(job) {
  const slot = Symbol.for('appraise.action.expect')
  if (job.testModule) globalThis[slot] = actionExpect(createRequire(job.testModule)(job.testModule).expect)
  // None of these is reachable by name either: the static check refuses them before an action gets here.
  for (const name of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'BroadcastChannel'])
    delete globalThis[name]
  globalThis.console = { debug: log, error: log, info: log, log, warn: log }
  const { handler } = await import(job.module)
  delete globalThis[slot]
  if (typeof handler !== 'function') throw new Error('The code doesn’t export a handler function.')
  return handler
}

async function start(job) {
  const handler = await loadHandler(job)
  const context = { runtime: job.runtime, signal: new AbortController().signal }
  if (job.page) Object.assign(context, pageContext(job.page))
  finish({ ok: true, output: await handler(job.inputs, context) })
}

async function hear(message) {
  await listeners.get(message.listener)?.(received(message))
}

function settle(message) {
  const waiting = pending.get(message.id)
  if (!waiting) return
  pending.delete(message.id)
  if (message.ok) return waiting.resolve(received(message))
  const { failure, reject } = waiting
  failure.stack = `Error: ${message.error}\n${String(failure.stack).split('\n').slice(1).join('\n')}`
  failure.message = message.error
  reject(failure)
}

const receivers = {
  start: message => start(message).catch(fail),
  url: message => pageUrls.set(message.root, message.url),
  event: message => hear(message).catch(fail),
  result: settle,
}
process.on('message', message => receivers[message.type](message))
process.on('unhandledRejection', fail)
process.on('uncaughtException', fail)
send({ type: 'ready' })
