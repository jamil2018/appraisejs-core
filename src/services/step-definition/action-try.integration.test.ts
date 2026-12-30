import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { runActionExample } from './action-runner'
import { actionTryAddress, readActionPage, tryOnPage, type ActionTryOptions } from './action-try'

const shop = `<!doctype html><title>Shop</title><h1>Products</h1>
<ul><li>Desk lamp <b data-testid="price">$42</b> <button onclick="document.querySelector('output').textContent='1 item'">Add to cart</button></li></ul>
<output></output><label>Search <input></label><label>Photo <input type="file"></label>
<button onclick="document.querySelector('output').textContent=confirm('Sure?')?'yes':'no'">Ask</button>
<a href="/help" target="_blank">Help</a>`

let server: Server
let appraise: Server
let baseUrl: string
const port = (item: Server) => (item.address() as AddressInfo).port

beforeAll(async () => {
  server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(request.url === '/help' ? '<title>Help</title><h1>Help</h1>' : shop)
  })
  appraise = createServer((_request, response) => response.end('AppraiseJS'))
  await Promise.all([server, appraise].map(item => new Promise<void>(done => item.listen(0, '127.0.0.1', done))))
  baseUrl = `http://127.0.0.1:${port(server)}`
  vi.stubEnv('PORT', String(port(appraise)))
})
afterAll(() => {
  vi.unstubAllEnvs()
  server.close()
  appraise.close()
})

/** The body of an action, as plain JavaScript so it can also ask for things the type check would refuse. */
async function tryBody(
  body: string,
  inputs: Record<string, unknown> = {},
  signal?: AbortSignal,
  options?: ActionTryOptions,
) {
  const source = `import { expect } from '@playwright/test'\nexport const handler = async (input, { page, baseUrl, resolveLocator }) => {\n${body}\n}`
  const [result] = await tryOnPage(
    { environmentName: 'Local', baseUrl, url: `${baseUrl}/products`, selectors: { Heading: 'h1' } },
    { compiledSource: source, handlerSource: source, runtime: 'browser' },
    [{ name: 'Example', inputs }],
    signal,
    options,
  )
  return result!
}

describe('trying an action on a page', () => {
  it.concurrent('acts on the page and returns its output, a picture and what it logged', async () => {
    const result = await tryBody(
      `const card = page.getByRole('listitem').filter({ hasText: input.product })
       await expect(card).toHaveCount(1)
       const price = Number((await card.getByTestId('price').innerText()).replace(/[^0-9.]/g, ''))
       expect(price).toBe(42)
       await card.getByRole('button', { name: /add/i }).click()
       await expect(page.locator('output')).toHaveText('1 item')
       await expect(resolveLocator('Heading')).not.toHaveText('Basket')
       console.log('found', price)
       return { price, items: await page.evaluate(selector => document.querySelector(selector).textContent, 'output') }`,
      { product: 'Desk lamp' },
    )
    expect(result).toMatchObject({ ok: true, output: { price: 42, items: '1 item' }, logs: ['found 42'] })
    expect(result.url).toBe(`${baseUrl}/products`)
    expect(result.screenshot).toMatch(/^data:image\/jpeg;base64,/)
  })

  it.concurrent('handles dialogs, new tabs and page addresses', async () => {
    const result = await tryBody(
      `page.once('dialog', dialog => dialog.accept())
       await page.getByRole('button', { name: 'Ask' }).click()
       await expect(page.locator('output')).toHaveText('yes')
       const [help] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'Help' }).click()])
       await expect(help).toHaveTitle('Help')
       const response = await page.goto('/help')
       return { help: help.url(), here: page.url(), status: response.status() }`,
    )
    expect(result).toMatchObject({
      ok: true,
      output: { help: `${baseUrl}/help`, here: `${baseUrl}/help`, status: 200 },
    })
  })

  it.concurrent('explains a failed check and names the line', async () => {
    const result = await tryBody(
      `await page.getByRole('heading').click()
       await expect(page.locator('h1')).toHaveText('Basket', { timeout: 200 })`,
    )
    expect(result).toMatchObject({ ok: false, line: 4 })
    expect(result.error).toMatch(/toHaveText[\s\S]*Basket[\s\S]*Products/)
    expect(result.screenshot).toBeTruthy()
  })

  it.concurrent.each([
    ['open a file', "await page.goto('file:///etc/hostname')", /only open web addresses/],
    ['open AppraiseJS', `await page.goto(input.own)`, /ERR_NAME_NOT_RESOLVED/],
    [
      'open AppraiseJS by another name',
      `await page.goto(input.own.replace('127.0.0.1', 'localhost'))`,
      /ERR_NAME_NOT_RESOLVED/,
    ],
    [
      'call AppraiseJS from the page',
      `await page.evaluate(own => fetch(own, { mode: 'no-cors' }), input.own)`,
      /Failed to fetch/,
    ],
    ['upload a file by path', "await page.getByLabel('Photo').setInputFiles('/etc/hostname')", /can’t read files/],
    ['save a picture', "await page.screenshot({ path: '/tmp/x.png' })", /page\.screenshot isn’t available/],
    ['reach the browser', 'page.context().browser()', /page\.context isn’t available/],
    ['send its own requests', 'await page.request.get(baseUrl)', /page\.request isn’t available/],
    [
      'build code from text',
      `([]).constructor.constructor('return process')()`,
      /Code generation from strings disallowed/,
    ],
  ])('refuses to %s', async (_name, body, message) => {
    const result = await tryBody(body, { own: `http://127.0.0.1:${port(appraise)}/` })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(message)
  })

  it.concurrent('stops an action that never finishes when it is cancelled', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 2_000)
    const result = await tryBody('while (true) {}', {}, controller.signal)
    expect(result).toMatchObject({ ok: false, error: 'The check was cancelled.' })
  })

  it.concurrent(
    'holds back a change even when the code hides that it failed',
    async () => {
      const save = `await page.evaluate(() => fetch('/save', { method: 'PUT' }).catch(() => undefined))`
      const [held, allowed, reading] = await Promise.all([
        tryBody(save, {}, undefined, { holdChanges: true }),
        tryBody(save),
        tryBody(`await page.goto('/help')`, {}, undefined, { holdChanges: true }),
      ])
      expect(held).toMatchObject({ ok: false, held: ['PUT /save'] })
      expect(allowed.ok).toBe(true)
      expect(reading.ok).toBe(true)
    },
    20_000,
  )

  it.concurrent('describes the page with what is needed to find things on it', async () => {
    const { page, title } = await readActionPage({
      environmentName: 'Local',
      baseUrl,
      url: `${baseUrl}/products`,
      selectors: {},
    })
    expect(title).toBe('Shop')
    expect(page).toContain('<b data-testid="price">$42</b>')
    expect(page).toContain('<input type="file">')
  })

  it('only opens pages of the chosen environment', () => {
    expect(actionTryAddress('https://shop.example/app', '/products?x=1')).toBe('https://shop.example/products?x=1')
    expect(actionTryAddress('https://shop.example/app', '')).toBe('https://shop.example/app')
    expect(() => actionTryAddress('https://shop.example', 'https://other.example/')).toThrow(/Enter a page on/)
    expect(() => actionTryAddress('https://shop.example', '//other.example')).toThrow(/Enter a page on/)
  })
})

it('refuses page calls the runner should never make, whatever the action process sends', async () => {
  const { ActionPageBridge } = await import('./action-page-bridge')
  const page = { on: vi.fn(), mainFrame: vi.fn(), url: () => 'about:blank', context: vi.fn(), screenshot: vi.fn() }
  const bridge = new ActionPageBridge(page as never, 'http://app.test', vi.fn())
  const target = { root: bridge.firstRoot, chain: [] as [string, unknown[]][] }
  await expect(bridge.run({ id: 1, target, method: 'screenshot', args: [{ path: '/x' }] })).rejects.toThrow(/available/)
  await expect(
    bridge.run({ id: 2, target: { ...target, chain: [['context', []]] }, method: 'newPage', args: [] }),
  ).rejects.toThrow(/available/)
  await expect(bridge.run({ id: 3, target, method: 'constructor', args: [] })).rejects.toThrow(/available/)
  expect(page.context).not.toHaveBeenCalled()
  expect(page.screenshot).not.toHaveBeenCalled()
})

it('gives an action that does not use the browser no page', async () => {
  const source = 'export const handler = async (input, context) => ({ page: typeof context.page, name: input.name })'
  await expect(
    runActionExample({
      compiledSource: source,
      handlerSource: source,
      runtime: 'node',
      inputs: { name: 'Ada' },
      timeoutMs: 5_000,
    }),
  ).resolves.toMatchObject({ ok: true, output: { page: 'undefined', name: 'Ada' } })
})
