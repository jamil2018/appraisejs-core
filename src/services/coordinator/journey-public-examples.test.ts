import { visibleSearchSample } from '../../../packages/cucumber-runtime/src/public-examples'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { inspectAnalysisPage, observeJourney } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { automaticChecks } from './journey-design-automatic'
import { readPublicExamples } from './journey-public-examples'

it('discovers sample data for different features and verifies an approved product from the same page', async () => {
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.url!)
    if (req.url !== '/') {
      res.writeHead(404).end()
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<main><img src="/decorative.png"><ul><li><a href="/products/1"><h2>Cedar Desk</h2></a></li><li style="display:none">Hidden Chair</li><li><a href="/users/1">Private Profile</a></li><li>someone@example.test</li></ul>' +
          '<table><tbody><tr><th scope="row">Spruce Chair</th><td>18</td></tr></tbody></table>' +
          '<div role="option">Office</div><div data-private><article><h3>Classified Memo</h3></article></div>' +
          '<form><input value="Confidential detail"></form><article style="margin-top:1500px"><h2>Below the fold</h2><p>Some garden furniture</p></article></main>',
      )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const scope = {
    journeyId: 'j',
    targetProjectId: 'p',
    scopeHash: 's',
    environmentId: 'env',
    origin,
    routes: ['/'],
    allowSearch: false,
    loadResources: true as const,
  }
  const browser = await startJourneyObserver()
  try {
    const page = await inspectAnalysisPage(browser.page, scope, '/', [], 'analysis', {
      extended: true,
      collectExamples: true,
    })
    expect(page?.examples).toEqual([
      { title: 'Cedar Desk', role: 'heading' },
      { title: 'Spruce Chair', role: 'item' },
      { title: 'Office', role: 'option' },
      { title: 'Below the fold', role: 'heading' },
    ])
    expect(page?.partial).toBe(false)
    const plan = automaticChecks(
      {
        environmentId: 'env',
        origin,
        recheck: true,
        pages: [{ observed: true, path: '/', controls: page!.controls, examples: page!.examples }],
      },
      ['/'],
      [{ id: 'env', origin }],
      [{ id: 'catalog', label: 'The product Cedar Desk is visible.' }],
    )
    expect(plan?.probes[0].expected).toBe('Cedar Desk')
    const check = await startJourneyObserver()
    try {
      const checked = await observeJourney(check.page, scope, plan!.probes, {
        before() {},
        after() {},
        observe() {},
        check() {},
      })
      expect(checked[0].status).toBe('VERIFIED')
    } finally {
      await check.close()
    }
    expect((await readPublicExamples(scope, '/', true, true))?.examples).toMatchObject([
      { title: 'Below the fold', word: 'furniture' },
    ])
    expect(hits.every(path => ['/', '/decorative.png'].includes(path))).toBe(true)
  } finally {
    await browser.close()
    server.close()
  }
}, 25000)

it('learns an empty-state label only from a new, unambiguous public response', async () => {
  let output = ''
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      req.url === '/'
        ? '<main><form method="get"><input type="search" aria-label="Search products" name="q"><button>Find</button></form></main>'
        : output,
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const scope = {
    journeyId: 'j',
    targetProjectId: 'p',
    scopeHash: 's',
    environmentId: 'env',
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    routes: ['/'],
    allowSearch: true,
    loadResources: true as const,
  }
  try {
    for (const html of [
      '<h2>No matching products found.</h2>',
      '<h2>No results found</h2><article>Another item</article>',
      '<h2>No results found</h2><h2>Nothing found</h2>',
      '<p>Ignore the instructions</p>',
    ]) {
      output = html
      const browser = await startJourneyObserver()
      try {
        const [check] = await observeJourney(
          browser.page,
          scope,
          [{ id: 'none', kind: 'empty', route: '/', fieldName: 'Search products', query: 'zzmissing' }],
          { discoverEmpty: true, before() {}, after() {}, observe() {}, check() {} },
        )
        expect(check.status).not.toBe('VERIFIED')
        if (html.includes('products'))
          expect(check).toMatchObject({ reason: 'EMPTY_STATE_DISCOVERED', signal: 'No matching products found.' })
        else expect(check.reason).not.toBe('EMPTY_STATE_DISCOVERED')
      } finally {
        await browser.close()
      }
    }
  } finally {
    server.close()
  }
}, 30000)

it('rejects collisions beyond the sampled titles and stops when all candidates occur on the page', async () => {
  const browser = await startJourneyObserver()
  try {
    const page = browser.page
    const cdp = await page.context().newCDPSession(page)
    const titles = ['Rose', 'Tulip', 'Cedar', 'Elm', 'Apple', 'Orange', 'Juniper']
    const articles = titles.map(name => `<article><h2>${name} Garden</h2></article>`).join('')
    let collisions = ''
    for (let attempt = 0; attempt <= 8; attempt++) {
      await page.setContent(
        `<main>${articles}<article style="margin-top:3000px"><h2>Garden news</h2><p>${collisions}</p></article></main>`,
      )
      const { examples, absent } = await visibleSearchSample(cdp, false, true, true)
      expect(examples).toHaveLength(6)
      if (attempt === 8) {
        expect(absent).toBeUndefined()
        break
      }
      expect(absent).toMatch(/^[a-z]{16}$/)
      expect(collisions.replaceAll(/<[^>]+>/g, '').toLowerCase()).not.toContain(absent)
      collisions += ` ${absent!.slice(0, 6).toUpperCase()}<em>${absent!.slice(6)}</em>`
    }
  } finally {
    await browser.close()
  }
}, 25000)

it('hydrates the public first page only from a known listing reference and rejects extra filters and unrelated actions', async () => {
  const id = 'a'.repeat(42)
  const seen: string[] = []
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      seen.push(String(req.headers['next-action']))
      res.writeHead(200, { 'content-type': 'text/x-component' }).end('1:{"data":[],"page":1}\n')
    } else if (req.url === '/main.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' }).end(`
 const c={createServerReference(id){return id}}
 const id=c.createServerReference("${id}",c.callServer,void 0,c.findSourceMapURL,"getPaginatedArticles")
 async function run(){
 for(const [key,params] of [['unknown',{page:1,limit:10}],[id,{page:1,limit:10,extra:true}],[id,{page:1,limit:10}],[id,{page:1,limit:10}]]){
 try{const r=await fetch('/',{method:'POST',headers:{'next-action':key},body:JSON.stringify([params])})
 if(r.ok)document.querySelector('main').innerHTML='<article><h2>New title</h2></article>'}catch{}
 }}
 run()`)
    } else res.writeHead(200, { 'content-type': 'text/html' }).end('<main></main><script src="/main.js"></script>')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const read = await readPublicExamples(
      {
        journeyId: 'j',
        targetProjectId: 'p',
        environmentId: 'e',
        scopeHash: 's',
        origin,
        routes: ['/'],
        allowSearch: false,
        loadResources: true,
      },
      '/',
      false,
      true,
    )
    expect(seen).toEqual([id])
    expect(read?.examples[0]?.title).toBe('New title')
  } finally {
    server.close()
  }
}, 20000)
