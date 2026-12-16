import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { guardVerifiedPage, publicReadPath } from '../../../packages/cucumber-runtime/src/verified-navigation'

const hits: { url: string; headers: IncomingHttpHeaders }[] = []
const server = createServer((request, response) => {
  hits.push({ url: request.method + ' ' + request.url, headers: request.headers })
  if (request.url === '/other') return response.writeHead(302, { location: '/article' }).end()
  if (request.headers.rsc) return response.writeHead(200, { 'content-type': 'text/x-component' }).end('flight')
  response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'first=hidden' }).end('<main>Public</main>')
})
let browser: Browser
let origin: string
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  browser = await chromium.launch()
})
afterAll(async () => {
  server.close()
  await browser?.close()
})

async function open(passive = false) {
  hits.length = 0
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const guard = await guardVerifiedPage(
    page,
    { origin, routes: ['/browse'], allowSearch: !passive, loadResources: true },
    passive ? () => undefined : undefined,
  )
  await page.goto(guard.allow('/browse'))
  await guard.settle()
  expect(guard.ready).toBe(true)
  return { page, guard }
}
it('rejects private and action routes even after decoding', () => {
  for (const path of [
    '/sign-in',
    '/log_out',
    '/admin',
    '/api/results',
    '/userSettings',
    '/resetPassword',
    '/a/%64elete',
    '/unsubscribe',
    '/billing',
    '/checkOut',
    '/orders/6',
    '/items/%252fprivate',
    '/%2fadmin',
    '//host',
    '/a?x=y',
    '/..',
    '/a#x',
  ])
    expect(publicReadPath(path), path).toBe(false)
  for (const path of ['/', '/browse', '/search/Orange%20jam', '/category/nature', '/items/18'])
    expect(publicReadPath(path), path).toBe(true)
})
it('allows one exact public SPA transition with validated, anonymous RSC headers', async () => {
  const { page, guard } = await open()
  guard.interact({ route: '/browse', destination: '/article' })
  const tree = encodeURIComponent(JSON.stringify(['', { children: ['browse', {}] }, null, null, true]))
  const result = await page.evaluate(async state => {
    document.cookie = 'extra=secret'
    const response = await fetch('/article?_rsc=abc', {
      headers: {
        RSC: '1',
        'Next-Router-State-Tree': state,
        'Next-Url': '/browse',
        'X-Extra': 'secret',
        Authorization: 'secret',
        Accept: 'secret',
      },
    })
    history.pushState({}, '', '/article')
    return response.text()
  }, tree)
  await guard.settle()
  expect(guard.ready).toBe(true)
  expect(result).toBe('flight')
  expect(hits[1].headers).toMatchObject({
    rsc: '1',
    'next-router-state-tree': tree,
    'next-url': '/browse',
    accept: 'text/x-component',
  })
  for (const name of ['cookie', 'authorization', 'x-extra', 'referer']) expect(hits[1].headers[name]).toBeUndefined()
  await page.evaluate(() => history.pushState({}, '', '/browse'))
  expect(guard.blocked).toBe('UNEXPECTED_NAVIGATION')
  await page.close()
})
it('permits local filters and hash and binds search to the approved value', async () => {
  const { page, guard } = await open()
  expect(() => guard.interact({ route: '/article' })).toThrow('OBSERVER_SCOPE')
  expect(() => guard.interact({ route: '/browse', destination: '/logout' })).toThrow('OBSERVER_SCOPE')
  guard.interact({ route: '/browse' })
  await page.evaluate(() => history.replaceState({}, '', '/browse?filter=popular#section'))
  await guard.settle()
  expect(guard.ready).toBe(true)
  guard.interact({ route: '/browse', query: 'Orange jam' })
  await page.goto(origin + '/search?q=Orange+jam')
  await guard.settle()
  expect(guard.ready).toBe(true)
  guard.interact({ route: '/search', query: 'Orange jam' })
  await page.goto(origin + '/search/Orange%20jam')
  await guard.settle()
  expect(guard.ready).toBe(true)
  expect(hits.map(x => x.url)).toEqual(['GET /browse', 'GET /search?q=Orange+jam', 'GET /search/Orange%20jam'])
  await page.close()
})
it('suppresses opaque suggestion writes only within the same-page input window', async () => {
  const { page, guard } = await open()
  const suggest = () =>
    page.evaluate(() => fetch('/browse', { method: 'POST', headers: { 'Next-Action': 'opaque' } }).catch(() => null))
  guard.watchInput()
  await suggest()
  await guard.settle()
  expect(guard.suppressed).toBe(true)
  expect(guard.ready).toBe(true)
  guard.interact({ route: '/browse', query: 'example' })
  await suggest()
  await page.evaluate(() => history.pushState({}, '', '/search/example'))
  await guard.settle()
  guard.disarm()
  expect(guard.suppressed).toBe(true)
  expect(guard.ready).toBe(true)
  await page.goto(guard.allow('/browse'))
  await guard.settle()
  expect(guard.suppressed).toBe(false)
  await suggest()
  expect(guard.blocked).toBe('UNAPPROVED_REQUEST')
  expect(hits.map(x => x.url)).toEqual(['GET /browse', 'GET /browse'])
  await page.close()
})
it.each([
  '/article',
  '/search/Other',
  '/search?q=Jam&token=x',
  '/search?q=Jam&q=Other',
  '/browse?action=delete',
  '/logout',
])('blocks %s before document dispatch', async path => {
  const { page, guard } = await open()
  guard.interact({ route: '/browse', query: 'Jam' })
  await page.goto(origin + path).catch(() => undefined)
  expect(guard.blocked).toBeTruthy()
  expect(hits).toHaveLength(1)
  await page.close()
})
it.each(['/api/delete', '/browse?%74oken=x', '/api/private', '/search/Other?_rsc=x'])(
  'denies unapproved data read %s',
  async path => {
    const { page, guard } = await open()
    guard.interact({ route: '/browse', query: 'Jam' })
    await page.evaluate(url => fetch(url, { headers: { RSC: '1' } }).catch(() => null), path)
    expect(guard.blocked).toBeTruthy()
    expect(hits).toHaveLength(1)
    await page.close()
  },
)
it('rejects redirects without following and forbids passive interaction', async () => {
  const passive = await open(true)
  expect(() => passive.guard.interact({ route: '/browse' })).toThrow('OBSERVER_SCOPE')
  expect(() => passive.guard.watchInput()).toThrow('OBSERVER_SCOPE')
  await passive.page.close()
  const { page, guard } = await open()
  guard.interact({ route: '/browse', destination: '/other' })
  await page.goto(origin + '/other').catch(() => undefined)
  expect(guard.blocked).toBe('REDIRECT_BLOCKED')
  expect(hits.map(x => x.url)).toEqual(['GET /browse', 'GET /other'])
  await page.close()
})
it.each(['Create', 'zzqvjkxunmatched?!', 'Ripe orange', 'x'.repeat(80)])(
  'allows an exact public encoded term %s as data',
  async query => {
    const { page, guard } = await open()
    guard.interact({ route: '/browse', query })
    const result = await page.evaluate(async value => {
      const path = '/search/' + encodeURIComponent(value)
      const response = await fetch(path + '?_rsc=1', {
        headers: { RSC: '1', 'Next-Router-State-Tree': 'invalid', 'Next-URL': '/private' },
      })
      history.pushState({}, '', path)
      return response.text()
    }, query)
    await guard.settle()
    expect(result).toBe('flight')
    expect(guard.ready).toBe(true)
    expect(hits[1].headers['next-router-state-tree']).toBeUndefined()
    expect(hits[1].headers['next-url']).toBeUndefined()
    await page.close()
  },
)
it('accepts the exact GET form action and rejects mismatched query parameters', async () => {
  const { page, guard } = await open()
  for (const query of ['bad/path', 'secret', 'email@example.test', 'x'.repeat(81)])
    expect(() => guard.interact({ route: '/browse', query })).toThrow('OBSERVER_SCOPE')
  guard.interact({ route: '/browse', destination: '/results', query: 'Jam' })
  await page.evaluate(() => {
    document.body.innerHTML = '<form action="/results" method="get"><input name="q" value="Jam"></form>'
    document.forms[0].requestSubmit()
  })
  await page.waitForURL(origin + '/results?q=Jam')
  await guard.settle()
  expect(guard.ready).toBe(true)
  guard.interact({ route: '/results', destination: '/search', query: 'Jam' })
  await page.goto(origin + '/search?q=Other').catch(() => undefined)
  expect(guard.blocked).toBeTruthy()
  expect(hits.map(x => x.url)).toEqual(['GET /browse', 'GET /results?q=Jam'])
  await page.close()
})
it('never dispatches speculative RSC reads but allows anonymous public data GETs', async () => {
  const { page, guard } = await open()
  guard.interact({ route: '/browse' })
  await page.evaluate(async () => {
    await fetch('/logout', {
      headers: { RSC: '1', 'Next-Router-Prefetch': '1', 'Next-Router-State-Tree': 'tree' },
    }).catch(() => null)
    await fetch('/api/public')
    history.pushState({}, '', '/browse?category=fruit')
  })
  await guard.settle()
  expect(guard.ready).toBe(true)
  expect(hits.map(x => x.url)).toEqual(['GET /browse', 'GET /api/public'])
  await page.close()
})
