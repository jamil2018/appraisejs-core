import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { readBrowserGrant } from './analysis-browser-grant'

type Saved = NonNullable<Awaited<ReturnType<typeof readBrowserGrant>>>
let saved: Saved
vi.setConfig({ testTimeout: 15_000 })
vi.mock('./quality-journey-internal-worker-authority', () => ({
  readInternalWorkerAuthority: async () => ({ journey: { activeCycleId: 'cycle', stage: 'ANALYSIS' } }),
}))
vi.mock('./analysis-browser-grant', async original => ({
  ...(await original<typeof import('./analysis-browser-grant')>()),
  readBrowserGrant: async () => saved,
  checkBrowserScope: async () => undefined,
  pendingBrowserPage: async () => undefined,
  saveBrowserRecord: async () => undefined,
}))
import { exploreBeforeAnalysis } from './analysis-browser'

const site: Record<string, string> = {}
const hits: string[] = []
let origin = ''
let other = ''
const outside = createServer((req, res) => {
  hits.push('OTHER ' + req.method + ' ' + req.url)
  res.setHeader('Access-Control-Allow-Origin', '*')
  if (req.url === '/items') return res.setHeader('Content-Type', 'application/json').end('{"name":"Copper Pan"}')
  res
    .setHeader('Content-Type', 'text/javascript')
    .end(`document.querySelector('main').insertAdjacentHTML('beforeend', '<button>Chat with us</button>')`)
})
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  hits.push(req.method + ' ' + req.url)
  if (req.url === '/api/me') return res.writeHead(401).end()
  if (req.url === '/api/cart' || req.url === '/graphql')
    return res.setHeader('Content-Type', 'application/json').end('{"name":"Copper Pan"}')
  const page = site[req.url ?? '']
  if (page?.startsWith('/')) return res.writeHead(302, { Location: page }).end()
  if (!page) return res.writeHead(404).end()
  res.setHeader('Content-Type', 'text/html; charset=utf-8').end('<!doctype html><main>' + page + '</main>')
})
beforeAll(async () => {
  for (const item of [server, outside]) {
    item.listen(0, '127.0.0.1')
    await once(item, 'listening')
  }
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  other = 'http://127.0.0.1:' + (outside.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
  outside.close()
})
beforeEach(() => {
  hits.length = 0
  for (const path of Object.keys(site)) delete site[path]
})

async function explore(objective = 'Check that visitors can sort products', grant: Partial<Saved['grant']> = {}) {
  saved = {
    hash: 'grant',
    cycleId: 'cycle',
    pages: undefined,
    grant: {
      environmentId: 'env',
      baseUrl: origin + '/',
      scopeVersion: 1,
      recheck: true,
      requirementHash: 'brief',
      startPath: '/',
      extended: true,
      onDemandSignIn: true,
      pageText: true,
      ...grant,
    },
  }
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work({}) } as unknown as PrismaClient
  const binding = { journeyId: 'journey', targetProjectId: 'project', attemptId: 'attempt' }
  const pages = await exploreBeforeAnalysis(
    client,
    binding as Parameters<typeof exploreBeforeAnalysis>[1],
    'brief',
    objective,
    [],
    async () => undefined,
  )
  return pages ?? []
}
const names = (page: Awaited<ReturnType<typeof explore>>[number]) => page.controls.map(control => control.name)
const script = (code: string) => '<button>Sort by price</button><h2></h2><script>' + code + '</script>'
const show = `.then(r => r.json()).then(data => { document.querySelector('h2').textContent = data.name })`

it.each([
  ['a visit counter', `fetch('/api/track', { method: 'POST', body: '{}' }).catch(() => {})`],
  ['a visit counter that reports its failure', `fetch('/api/track', { method: 'POST', body: '{}' })`],
  ['a beacon', `navigator.sendBeacon('/api/track', 'x')`],
  ['a sign-in check', `fetch('/api/me')`],
  ['live reload', `new WebSocket('ws://' + location.host + '/live')`],
  ['an embedded video', `document.body.append(document.createElement('iframe'))`],
  ['a command it runs itself', `fetch('/api/cart/clear').catch(() => {})`],
])('explores a page with %s and sends no write', async (_name, code) => {
  site['/'] = script(code)
  const [page] = await explore()
  expect(names(page)).toContain('Sort by price')
  expect(hits.filter(hit => hit !== 'GET /' && hit !== 'GET /api/me')).toEqual([])
})

it.each([
  ['its own cart address', () => `fetch('/api/cart')`],
  ['a GraphQL query', () => graphql('{ products { name } }')],
  ['another site', () => `fetch('${other}/items')`],
])('waits for content that a page reads from %s', async (_name, read) => {
  site['/'] = script(read() + show)
  const [page] = await explore()
  expect(page).toMatchObject({ observed: true, headings: ['Copper Pan'] })
  expect(page.partial).toBeUndefined()
})
const graphql = (query: string) =>
  `fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '${query}' }) })`

it('holds a GraphQL change and says that the page is incomplete', async () => {
  site['/'] = script(graphql('mutation { visit { name } }') + show)
  expect((await explore())[0]).toMatchObject({
    observed: true,
    partial: true,
    limitations: expect.arrayContaining(['held']),
  })
  expect(hits).toEqual(['GET /'])
})

it('uses a control that a script from another site adds', async () => {
  site['/'] = `<h1>Shop</h1><script src="${other}/chat.js"></script>`
  expect(names((await explore())[0])).toContain('Chat with us')
})

it('names ordinary controls and shares visible text, without secrets or private and hidden parts', async () => {
  const key = 'k9'.repeat(20)
  site['/'] = `<h1>Pans: 20% off</h1><p>Free delivery over $50.</p>
    <a href="/news">News &amp; offers</a><a href="/login">Log in</a><a href="/users/jane">Jane Doe</a>
    <button style="text-transform:uppercase">Add to basket</button><button>
      View <b>sizes</b></button><button title="Close"><svg width="9" height="9"></svg></button>
    <p>API key: ${key}</p><p>Order code ${key}</p><p data-private>Balance 12</p><p hidden>Draft</p>
    <input value="typed secret value"><div style="height:3000px"></div><button>Show older</button>`
  const [page] = await explore()
  expect(names(page)).toEqual(
    expect.arrayContaining(['News & offers', 'Log in', 'Add to basket', 'View sizes', 'Close', 'Show older']),
  )
  expect(page.controls.find(control => control.name === 'Show older')?.enabled).toBe(true)
  expect(names(page)).not.toContain('Jane Doe')
  expect(page.headings).toEqual(['Pans: 20% off'])
  expect(page.text).toContain('Free delivery over $50.')
  expect(JSON.stringify(page)).not.toMatch(new RegExp(key + '|Balance|Draft|typed secret'))
})

it('shares no page text for a Journey that started before page text was shared', async () => {
  site['/'] = '<h1>Pans</h1><button>Sort by price</button>'
  const [page] = await explore(undefined, { pageText: undefined })
  expect(page.headings ?? page.text).toBeUndefined()
})

it.each(['server', 'script'])('explores the page that a %s redirect opens', async kind => {
  site['/'] = kind === 'server' ? '/home' : '<script>location.replace("/home")</script>'
  site['/home'] = '<h1>Welcome</h1><button>Sort by price</button>'
  expect(await explore()).toMatchObject([{ path: '/home', redirectedFrom: '/', observed: true }])
})

it('follows links beyond the named page, relevant ones first and one of each kind, but never a command', async () => {
  site['/'] = `<a href="/about">About</a><a href="/items/1">Pan</a><a href="/items/2">Pot</a>
    <a href="/logout">Leave</a><a href="/cart/clear">Empty it</a><a href="/products">All</a>`
  for (const path of ['/about', '/items/1', '/items/2', '/products', '/logout', '/cart/clear'])
    site[path] = '<h1>Page</h1><button>Sort by price</button>'
  const pages = await explore('Check that visitors can sort products at ' + origin + '/')
  expect(pages.map(page => page.path)).toEqual(['/', '/products', '/about', '/items/1'])
  expect(hits).not.toEqual(expect.arrayContaining([expect.stringMatching(/logout|clear/)]))
}, 20_000)
