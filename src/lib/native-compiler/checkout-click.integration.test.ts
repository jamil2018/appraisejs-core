import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'

import { createCheckoutClickProbe } from './checkout-click-v1.test-fixture'

const requireRuntime = createRequire(process.env.APPRAISE_NATIVE_RUNTIME_PACKAGE || import.meta.url)
type Mode =
  'ordinary' | 'covered' | 'replace' | 'duplicate' | 'lost-response' | 'lost-before-headers' | 'replace-on-pointerdown'
type ClickPath = 'canonical' | 'pinned-playwright' | 'pinned-selenium'
const expectedEvents = ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click', 'submit']
const posts = new Map<string, URLSearchParams[]>()
const orders = new Map<string, { id: string; target: string | null }>()
const recorded = new EventEmitter()
const receipts = new Map<string, number>()
const statusReads = new Map<string, number>()
type StatusFault = 'missing' | 'foreign-intent' | 'wrong-target' | 'redirect'
const statusFaults = new Map<string, StatusFault>()

function checkout(trial: string, mode: Mode) {
  return `<!doctype html><meta charset="utf-8"><title>Checkout</title>
  <style>#cover{position:fixed;inset:0;z-index:2;background:#eee}</style>
  ${mode === 'replace' ? '<div style="height:180vh"></div>' : ''}
  <form method="POST" action="/order/${trial}">
    <button name="target" value="original" class="buy">Place order</button>
    ${mode === 'duplicate' ? '<button name="target" value="duplicate" class="buy">Place order</button>' : ''}
    <input type="hidden" name="checkoutIntent" value="${trial}"><input type="hidden" name="events"><input type="hidden" name="barrier">
  </form>
  ${mode === 'covered' || mode === 'replace' ? '<div id="cover">Loading</div>' : ''}
  <script>
  const form = document.querySelector('form'), original = document.querySelector('.buy')
  window.clickEvents = []
  window.replaced = false
  for (const name of ${JSON.stringify(expectedEvents)}) {
    document.addEventListener(name, e => {
      const recipient = e.type === 'submit' ? e.submitter : e.target
      const identity = recipient.value || recipient.id || recipient.tagName
      window.clickEvents.push([e.type, identity, e.isTrusted])
      if (name === 'submit') {
        form.elements.events.value = JSON.stringify(window.clickEvents)
        form.elements.barrier.value = String(window.replaced)
      }
    }, true)
  }
  if (${JSON.stringify(mode)} === 'replace-on-pointerdown') {
    original.addEventListener('pointerdown', () => {
      const next = original.cloneNode(true)
      next.value = 'replacement'
      original.replaceWith(next)
      window.replaced = true
    }, {once:true})
  }
  if (${JSON.stringify(mode)} === 'replace') {
    // Only a driver scroll can bring the offscreen original into the viewport.
    // The opaque cover remains until that layout transition. No timer chooses when it disappears.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting) || scrollY === 0) return
      observer.disconnect()
      const next = original.cloneNode(true)
      next.value = 'replacement'
      original.replaceWith(next)
      document.querySelector('#cover').remove()
      window.replaced = true
    })
    observer.observe(original)
  }
  </script>`
}

const server = createServer(async (req, res) => {
  const [route, trial, mode] = (req.url || '/').slice(1).split('/')
  if (
    route === 'checkout' &&
    trial &&
    [
      'ordinary',
      'covered',
      'replace',
      'duplicate',
      'lost-response',
      'lost-before-headers',
      'replace-on-pointerdown',
    ].includes(mode || '')
  ) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(checkout(trial, mode as Mode))
  } else if (route === 'order' && req.method === 'POST' && trial && posts.has(trial)) {
    let body = ''
    for await (const part of req) body += part.toString()
    const submission = new URLSearchParams(body)
    if (submission.get('checkoutIntent') !== trial) return void res.writeHead(400).end()
    posts.get(trial)!.push(submission)
    // This disposable merchant implements its own idempotency. A click adapter cannot supply that guarantee.
    if (!orders.has(trial)) orders.set(trial, { id: 'order-' + (orders.size + 1), target: submission.get('target') })
    recorded.emit(trial)
    if (trial.endsWith('-lost-response')) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': 4096 })
      res.write('<title>Incomplete response</title>', () => res.destroy())
    } else if (trial.endsWith('-lost-before-headers')) {
      if (posts.get(trial)!.length === 1) res.destroy()
      else res.writeHead(303, { location: '/receipt/' + trial }).end()
    } else res.writeHead(303, { location: '/receipt/' + trial }).end()
  } else if (route === 'receipt-status' && req.method === 'GET' && trial && !mode) {
    statusReads.set(trial, (statusReads.get(trial) || 0) + 1)
    const order = orders.get(trial)
    const fault = statusFaults.get(trial)
    if (!order || fault === 'missing') res.writeHead(404).end()
    else if (fault === 'redirect') res.writeHead(302, { location: '/receipt/' + trial }).end()
    else
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          intentId: fault === 'foreign-intent' ? trial + '-different' : trial,
          target: fault === 'wrong-target' ? 'replacement' : order.target,
          orderId: order.id,
        }),
      )
  } else if (route === 'receipt' && trial && orders.has(trial)) {
    receipts.set(trial, (receipts.get(trial) || 0) + 1)
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<title>Order receipt</title><p>' + orders.get(trial)!.id + '</p>')
  } else res.writeHead(404).end()
})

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
describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('one checkout click per invocation', () => {
  let origin: string
  let browser: Awaited<ReturnType<typeof chromium.launch>>
  let page: Page
  let driver: Awaited<ReturnType<typeof launchDriver>>
  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Loopback fixture unavailable')
    origin = 'http://127.0.0.1:' + address.port
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    page = await browser.newPage()
    page.setDefaultTimeout(1600)
    driver = await launchDriver()
  }, 30_000)
  afterAll(async () => {
    try {
      await driver?.quit()
    } finally {
      await browser?.close()
      server.closeAllConnections()
      await new Promise<void>(r => server.close(() => r()))
    }
  })
  async function click(path: ClickPath, url: string) {
    if (path === 'canonical') {
      return executeBrowserOperation('browser.mouse.click@1', {
        world: { page },
        baseUrl: url,
        inputs: { target: '.buy' },
        resolveLocator: ref => page.locator(String(ref)),
        resolveSelector: ref => String((ref as { id: string }).id),
      })
    }
    if (path === 'pinned-playwright') {
      const handles = await page.locator('.buy').elementHandles()
      try {
        if (handles.length !== 1) throw new Error('Cardinality')
        return await handles[0]!.click()
      } finally {
        await Promise.all(handles.map(h => h.dispose()))
      }
    }
    const elements = await driver.findElements(requireRuntime('selenium-webdriver').By.css('.buy'))
    if (elements.length !== 1) throw new Error('Cardinality')
    return elements[0].click()
  }
  async function openCheckout(path: ClickPath, url: string) {
    if (path === 'pinned-selenium') await driver.get(url)
    else {
      await page.close()
      page = await browser.newPage()
      page.setDefaultTimeout(1600)
      await page.goto(url)
    }
  }

  for (const path of ['pinned-playwright', 'pinned-selenium'] as const) {
    it(path + ' delivers release events to a replacement after pointerdown', async () => {
      const trial = path + '-replace-on-pointerdown'
      const url = origin + '/checkout/' + trial + '/replace-on-pointerdown'
      posts.set(trial, [])
      await openCheckout(path, url)
      const probe = createCheckoutClickProbe({ origin, intentId: trial, target: 'original' })
      let resolved = false
      await probe.dispatchOnce(async () => {
        await click(path, url)
        resolved = true
      })
      expect(resolved).toBe(true)
      const events =
        path === 'pinned-selenium'
          ? await driver.executeScript('return window.clickEvents')
          : await page.evaluate('window.clickEvents')
      expect(events).toEqual([
        ['pointerdown', 'original', true],
        ['mousedown', 'FORM', true],
        ['pointerup', 'replacement', true],
        ['mouseup', 'replacement', true],
      ])
      expect(await probe.reconcile()).toBe('UNKNOWN')
      expect(statusReads.get(trial)).toBe(1)
      expect(posts.get(trial)).toHaveLength(0)
      expect(orders.has(trial)).toBe(false)
      expect(receipts.has(trial)).toBe(false)
    })

    it(path + ' reconciles a truncated response through scoped read-only status', async () => {
      const trial = path + '-reconcile-lost-response'
      const url = origin + '/checkout/' + trial + '/lost-response'
      posts.set(trial, [])
      await openCheckout(path, url)
      const before = orders.size
      const probe = createCheckoutClickProbe({ origin, intentId: trial, target: 'original' })
      await Promise.all([
        once(recorded, trial, { signal: AbortSignal.timeout(3000) }),
        probe.dispatchOnce(() => click(path, url)),
      ])
      expect(posts.get(trial)).toHaveLength(1)
      const order = orders.get(trial)
      expect(order?.target).toBe('original')
      expect(await probe.reconcile()).toBe('VERIFIED')
      expect(await probe.reconcile()).toBe('VERIFIED')
      // Change only what this synthetic status service returns. Keep the actual order and attempt intact.
      for (const fault of ['missing', 'foreign-intent', 'wrong-target', 'redirect'] as const) {
        statusFaults.set(trial, fault)
        expect(await probe.reconcile(), fault).toBe('UNKNOWN')
      }
      let retried = false
      await expect(
        probe.dispatchOnce(async () => {
          retried = true
        }),
      ).rejects.toThrow('already consumed')
      expect(retried).toBe(false)
      expect(statusReads.get(trial)).toBe(6)
      expect(receipts.has(trial)).toBe(false)
      expect(posts.get(trial)).toHaveLength(1)
      expect(orders.size).toBe(before + 1)
      expect(orders.get(trial)).toBe(order)
    })
  }
  for (const path of ['canonical', 'pinned-playwright', 'pinned-selenium'] as const) {
    it.each(['ordinary', 'covered', 'replace', 'duplicate', 'lost-response', 'lost-before-headers'] as const)(
      path + ' on %s checkout',
      async mode => {
        const trial = path + '-' + mode
        const url = origin + '/checkout/' + trial + '/' + mode
        posts.set(trial, [])
        const webdriver = path === 'pinned-selenium'
        await openCheckout(path, url)
        const previousOrderCount = orders.size
        let failure: string | undefined
        try {
          await click(path, url)
        } catch (error) {
          const e = error as Error & { code?: string }
          if (e.message === 'Cardinality') failure = 'cardinality'
          else if (path === 'pinned-playwright' && e.message.includes('not attached')) failure = 'detached'
          else failure = e.code || e.name
        }
        const receipted =
          mode === 'ordinary' || mode === 'lost-before-headers' || (mode === 'replace' && path === 'canonical')
        const receiptUrl = origin + '/receipt/' + trial
        if (receipted) {
          if (webdriver) await driver.wait(requireRuntime('selenium-webdriver').until.urlIs(receiptUrl), 3000)
          else await page.waitForURL(receiptUrl)
        }
        // A truncated response has no receipt navigation barrier. WebDriver can
        // return before the loopback merchant records this single submission.
        if (mode === 'lost-response' && !orders.has(trial)) {
          await once(recorded, trial, { signal: AbortSignal.timeout(3000) })
        }
        const submitted = posts.get(trial)!
        const accepted = receipted || mode === 'lost-response'
        const recipient = mode === 'replace' ? 'replacement' : 'original'
        const expectedTrace = expectedEvents.map(event => [event, recipient, true])
        expect(receipts.get(trial) || 0).toBe(receipted ? 1 : 0)
        expect(orders.size - previousOrderCount).toBe(accepted ? 1 : 0)
        expect(submitted).toHaveLength(mode === 'lost-before-headers' ? 2 : accepted ? 1 : 0)
        if (accepted) {
          expect(failure).toBeUndefined()
          expect(orders.get(trial)?.target).toBe(recipient)
          for (const form of submitted) {
            expect(form.get('target')).toBe(recipient)
            expect(form.get('barrier')).toBe(String(mode === 'replace'))
            expect(JSON.parse(form.get('events')!)).toEqual(expectedTrace)
            expect(form.toString()).toBe(submitted[0]!.toString())
          }
        } else {
          const read = (key: 'clickEvents' | 'replaced') =>
            webdriver ? driver.executeScript('return window.' + key) : page.evaluate('window.' + key)
          expect(await read('clickEvents')).toEqual([])
          expect(await read('replaced')).toBe(mode === 'replace')
          if (mode === 'duplicate')
            expect(failure).toBe(path === 'canonical' ? 'operation_locator_cardinality' : 'cardinality')
          if (mode === 'replace') expect(failure).toBe(webdriver ? 'StaleElementReferenceError' : 'detached')
          if (mode === 'covered') {
            const blocked = {
              canonical: 'operation_execution_failed',
              'pinned-playwright': 'TimeoutError',
              'pinned-selenium': 'ElementClickInterceptedError',
            }
            expect(failure).toBe(blocked[path])
          }
        }
      },
      15_000,
    )
  }
})
