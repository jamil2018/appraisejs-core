// Unreviewed Selenium Action code is isolated from the native driver in this permission-restricted process.
const send = process.send.bind(process)
let next = 0
const pending = new Map()
const call = (method, args) =>
  new Promise((resolve, reject) => {
    const id = ++next
    pending.set(id, { resolve, reject })
    send({ type: 'call', id, method, args })
  })
const methods = (names, prefix, args = []) =>
  Object.freeze(Object.fromEntries(names.map(name => [name, (...values) => call(prefix + name, [...args, ...values])])))
const driver = methods(['getTitle', 'getCurrentUrl'], 'driver.')
const resolveLocator = async reference => {
  const handle = await call('resolveLocator', [reference])
  return methods(
    ['getText', 'getProperty', 'getAttribute', 'isDisplayed', 'isEnabled', 'isSelected', 'click', 'clear', 'sendKeys'],
    'element.',
    [handle],
  )
}
for (const name of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'BroadcastChannel']) delete globalThis[name]
let finished = false
const finish = (ok, error) => {
  if (finished) return
  finished = true
  send({ type: 'done', ok, error })
}
process.on('unhandledRejection', error => finish(false, String(error)))
process.on('uncaughtException', error => finish(false, String(error)))
let started = false
process.on('message', async message => {
  if (message.type === 'result') {
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.ok) waiter.resolve(message.value)
    else waiter.reject(new Error(message.error))
    return
  }
  if (message.type !== 'start' || started) return
  started = true
  try {
    const actionModule = await import(message.module)
    const handler = actionModule[message.exportName]
    const output = await handler(
      Object.freeze(message.inputs),
      Object.freeze({
        engine: 'selenium',
        runtime: 'browser',
        driver,
        resolveLocator,
        baseUrl: message.baseUrl,
        signal: new AbortController().signal,
      }),
    )
    if (!output || Object.getPrototypeOf(output) !== Object.prototype || Reflect.ownKeys(output).length)
      throw new Error('Selenium Action must return an empty output object')
    if (pending.size) throw new Error('Selenium Action left unresolved WebDriver calls')
    finish(true)
  } catch (error) {
    finish(false, error instanceof Error ? error.message : String(error))
  }
})
send({ type: 'ready' })
