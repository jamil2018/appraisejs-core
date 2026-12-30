import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { guardVerifiedPage, publicReadPath } from '../../../packages/cucumber-runtime/src/verified-navigation'

const hits: { url: string; headers: IncomingHttpHeaders }[] = []
let bundle = ''
const server = createServer((request, response) => {
  if (request.url === '/app.js') return response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
  if (request.url === '/catalog/search' && request.method === 'POST') {
    hits.push({ url: 'POST /catalog/search', headers: request.headers })
    return response.writeHead(200, { 'content-type': 'application/json' }).end('[]')
  }
  hits.push({ url: request.method + ' ' + request.url, headers: request.headers })
  if (request.method === 'POST')
    return response.writeHead(200, { 'content-type': 'text/x-component' }).end('0:{"a":"$@1"}\n1:[]\n')
  if (request.url === '/other') return response.writeHead(302, { location: '/article' }).end()
  if (request.headers.rsc) return response.writeHead(200, { 'content-type': 'text/x-component' }).end('flight')
  response
    .writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'first=hidden' })
    .end('<main>Public</main>' + (bundle ? '<script src="/app.js"></script>' : ''))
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

type Ask = Parameters<typeof guardVerifiedPage>[1]['ask']
async function open(passive = false, script = '', ask?: Ask) {
  bundle = script
  hits.length = 0
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const guard = await guardVerifiedPage(
    page,
    { origin, routes: ['/browse'], allowSearch: !passive, loadResources: true, ask },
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
  for (const path of [
    '/',
    '/browse',
    '/search/Orange%20jam',
    '/category/nature',
    '/items/18',
    '/api/results',
    '/items/2026/18',
  ])
    expect(publicReadPath(path), path).toBe(true)
})
it('allows independent reads, custom facets and pagination without treating them as a result', async () => {
  const { page, guard } = await open()
  guard.interact({ route: '/browse', query: 'Jam', keyboardSearch: true })
  await page.evaluate(async () => {
    await fetch('/api/catalog?facet=green&facet=red&cursor=123456')
    await fetch('/api/status', { method: 'HEAD' })
    await fetch('/layout?_rsc=a', { headers: { RSC: '1' } })
    history.pushState({}, '', '/catalog?keyword=Jam&rating=4')
  })
  await guard.settle()
  expect(guard.ready).toBe(true)
  expect(guard.confirmedEmpty).toBe(false)
  expect(hits.map(x => x.url)).toEqual([
    'GET /browse',
    'GET /api/catalog?facet=green&facet=red&cursor=123456',
    'HEAD /api/status',
    'GET /layout?_rsc=a',
  ])
  await page.close()
})
it.each([
  '/api/vote?id=1',
  '/api/list?vote=1',
  '/api/list?do=delete',
  '/api/list?logout=1',
  '/api/list?operation=update',
])('never sends %s for a page that asks for it while opening, and keeps the page', async path => {
  const { page, guard } = await open()
  await page.evaluate(url => fetch(url).catch(() => null), path)
  expect(hits).toHaveLength(1)
  expect(guard.ready).toBe(true)
  expect(guard.held).toBe(true)
  await page.close()
})
it.each([
  { query: 'Jam  ', keyboardSearch: true as const },
  { query: 'Jam ' },
  { query: 'Jam ', keyboardSearch: true as const, replayUrl: '/search/Jam%20' },
])('keeps a changed input or replay URL distinct', async input => {
  const { page, guard } = await open()
  guard.interact({ route: '/browse', ...input })
  await page.goto(origin + '/search/Jam').catch(() => undefined)
  expect(guard.blocked).toBeTruthy()
  expect(hits).toHaveLength(1)
  await page.close()
})
it('holds a hidden GET effect until a person allows that exact request, and never repeats it', async () => {
  const run = async (path: string, answer?: 'ALLOWED' | 'REFUSED', repeat = false) => {
    const ask = answer && vi.fn(async () => answer)
    const { page, guard } = await open(false, '', ask)
    guard.interact({ route: '/browse', control: 'button' })
    await page.evaluate(
      async ({ path, repeat }) => {
        const send = () => fetch(path).catch(() => null)
        await send()
        if (repeat) await send()
      },
      { path, repeat },
    )
    await guard.settle()
    await page.close()
    return { pending: guard.pendingEffect, blocked: guard.blocked, asked: ask?.mock.calls.length }
  }
  expect(await run('/api/vote?id=1')).toMatchObject({ pending: { method: 'GET', path: '/api/vote?id=1' } })
  expect(hits).toHaveLength(1)
  hits.length = 0
  expect(await run('/api/vote?id=1', 'REFUSED')).toMatchObject({ blocked: 'PERMISSION_REFUSED', asked: 1 })
  expect(hits).toHaveLength(1)
  hits.length = 0
  expect(await run('/api/vote?id=1', 'ALLOWED', true)).toMatchObject({ asked: 1 })
  expect(hits.map(h => h.url)).toEqual(['GET /browse', 'GET /api/vote?id=1'])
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
it.each([
  'named search',
  'extra argument',
  'no field',
  'changed operation',
  'mutation',
  'composite',
  'local function',
  'conflict',
  'comment',
  'changed query',
  'changed route',
])('scopes anonymous search POSTs to the approved public query and operation (%s)', async variant => {
  const action = '4'.repeat(42)
  const reference = (name: string) =>
    '(0,e.createServerReference)("' + action + '",e.callServer,void 0,e.findSourceMapURL,"' + name + '");'
  const script =
    'const e={createServerReference(){}};' +
    (variant === 'comment' ? '//' : '') +
    (variant === 'local function'
      ? 'function createServerReference(){};createServerReference("' + action + '",null,null,null,"searchBooks");'
      : reference(
          variant === 'mutation' ? 'searchAndDelete' : variant === 'composite' ? 'findBooksAndNotify' : 'searchBooks',
        )) +
    (variant === 'conflict' ? reference('saveBook') : '')
  const { page, guard } = await open(false, script)
  guard.watchInput('Jam', variant === 'no field' ? undefined : 'Search')
  const body = variant === 'extra argument' ? ['Jam', 1] : [variant === 'changed query' ? 'Ham' : 'Jam']
  const result = await page.evaluate(
    async ({ action, body, url }) => {
      document.cookie = 'extra=private'
      return fetch(url, {
        method: 'POST',
        headers: { 'next-action': action, 'x-other': 'private', authorization: 'private' },
        body: JSON.stringify(body),
      })
        .then(r => r.status)
        .catch(() => null)
    },
    {
      action: variant === 'changed operation' ? '5'.repeat(42) : action,
      body,
      url: variant === 'changed route' ? '/other' : '/browse',
    },
  )
  await guard.settle()
  if (variant === 'named search') {
    expect(result).toBe(200)
    expect(hits.map(h => h.url)).toEqual(['GET /browse', 'POST /browse'])
    expect(hits[1].headers['next-action']).toBe(action)
    for (const name of ['authorization', 'cookie', 'x-other']) expect(hits[1].headers[name]).toBeUndefined()
  } else {
    expect(result).toBeNull()
    expect(hits).toHaveLength(1)
    expect(guard.suppressed || !!guard.blocked).toBe(true)
  }
  await page.close()
})
it.each(['next', 'json'])('shares a single POST allowance when %s goes first', async order => {
  const action = 'a'.repeat(42)
  const { page, guard } = await open(
    false,
    'const e={createServerReference(){}};e.createServerReference("' +
      action +
      '",e.callServer,void 0,e.findSourceMapURL,"searchBooks");',
  )
  guard.watchInput('Jam', 'Search')
  await page.evaluate(
    async ({ order, action }) => {
      const next = () =>
        fetch('/browse', { method: 'POST', headers: { 'next-action': action }, body: '["Jam"]' }).catch(() => null)
      const json = () =>
        fetch('/catalog/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{"q":"Jam"}',
        }).catch(() => null)
      for (const send of order === 'next' ? [next, json] : [json, next]) await send()
    },
    { order, action },
  )
  await guard.settle()
  expect(hits.map(h => h.url)).toEqual(['GET /browse', order === 'next' ? 'POST /browse' : 'POST /catalog/search'])
  await page.close()
})
it.each([
  ['/catalog/search', '{"query":"Jam"}', true],
  ['/catalog/search', '{"query":"Ham"}', false],
  ['/catalog/search', '{"query":"Jam","save":true}', false],
  ['/catalog/search', '{"query":"Ham","query":"Jam"}', false],
  ['/notifications/search', '{"query":"Jam"}', false],
  ['/catalog/delete/search', '{"query":"Jam"}', false],
  ['/catalog/search?save=true', '{"query":"Jam"}', false],
  ['/catalog/search', 'q=Jam&q=Ham', false],
  ['/catalog/search', 'q=Jam&confirm=true', false],
  ['/catalog/search', 'q=Jam', true],
] as const)('checks background search %s %s', async (url, body, allowed) => {
  const { page, guard } = await open()
  guard.watchInput('Jam', 'Search')
  const status = await page.evaluate(
    async ({ url, body }) =>
      fetch(url, {
        method: 'POST',
        body,
        headers: {
          'content-type': body.startsWith('{') ? 'application/json' : 'application/x-www-form-urlencoded',
          authorization: 'private',
          'x-http-method-override': 'DELETE',
        },
      })
        .then(r => r.status)
        .catch(() => null),
    { url, body },
  )
  await guard.settle()
  expect(status).toBe(allowed ? 200 : null)
  expect(hits.length).toBe(allowed ? 2 : 1)
  if (allowed)
    for (const name of ['authorization', 'cookie', 'x-http-method-override'])
      expect(hits[1].headers[name]).toBeUndefined()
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
  expect(guard.ready).toBe(true)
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
