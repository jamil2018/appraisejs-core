import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { inspectAnalysisPage } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { readJourneyLiveView } from './journey-live-view'

const server = createServer((_request, response) => {
  response.setHeader('content-type', 'text/html')
  response.end(
    '<body style="margin:0"><main><h1>Shop</h1><button style="position:absolute;left:25vw;top:50vh;width:25vw;height:10vh">Search</button></main>',
  )
})
let origin = ''
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
})

async function inspect(journeyId: string, path: string, signedIn = false) {
  const view = { journeyId, targetProjectId: 'project' }
  const browser = await startJourneyObserver({ ...view, signedIn })
  try {
    await inspectAnalysisPage(
      browser.page,
      { ...view, environmentId: 'env', scopeHash: 'scope', origin, routes: [path], allowSearch: false },
      path,
      ['Search'],
    )
    return { during: readJourneyLiveView(view, 0, false), view }
  } finally {
    await browser.close()
  }
}

it('shows the inspected page with its controls outlined, and only to its own Journey', async () => {
  const { during, view } = await inspect('shop', '/products')
  expect(during).toMatchObject({ path: '/products', live: true, personal: false })
  expect(Buffer.from(during!.image!, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  expect(during!.marks).toContainEqual({
    x: expect.closeTo(0.25, 2),
    y: expect.closeTo(0.5, 2),
    width: expect.closeTo(0.25, 2),
    height: expect.closeTo(0.1, 2),
  })
  const after = readJourneyLiveView(view, 0, false)
  expect(after).toMatchObject({ live: false, image: expect.any(String) })
  expect(readJourneyLiveView(view, after!.sequence, false)).not.toHaveProperty('image')
  expect(readJourneyLiveView({ ...view, targetProjectId: 'other' }, 0, true)).toBeNull()
}, 20_000)

it('withholds signed-in and account pages until the person asks to see them', async () => {
  for (const [journeyId, path, signedIn] of [
    ['signed-in', '/products', true],
    ['account', '/account', false],
  ] as const) {
    const { during, view } = await inspect(journeyId, path, signedIn)
    expect(during).toMatchObject({ path, personal: true })
    expect(during).not.toHaveProperty('image')
    expect(readJourneyLiveView(view, 0, true)).toHaveProperty('image')
  }
}, 20_000)
