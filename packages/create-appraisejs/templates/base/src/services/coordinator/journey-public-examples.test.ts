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
    expect(await readPublicExamples(scope, '/', true, true)).toMatchObject([
      { title: 'Below the fold', word: 'furniture' },
    ])
    expect(hits.every(path => ['/', '/decorative.png'].includes(path))).toBe(true)
  } finally {
    await browser.close()
    server.close()
  }
}, 25000)
