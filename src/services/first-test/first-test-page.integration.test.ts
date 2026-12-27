import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { headingText, isSameSite, parseFirstTestAddress, readFirstTestPage } from './first-test-page'

describe('parseFirstTestAddress', () => {
  it.each([
    ['example.com/pricing', 'https://example.com/pricing'],
    ['localhost:3000', 'http://localhost:3000/'],
    [' http://example.com/reset?token=secret#top ', 'http://example.com/reset'],
  ])('reads %s', (typed, expected) => {
    expect(parseFirstTestAddress(typed).href).toBe(expected)
  })

  it.each(['', 'not a url', 'file:///etc/passwd', 'https://user:pass@example.com'])('refuses “%s”', typed => {
    expect(() => parseFirstTestAddress(typed)).toThrow()
  })
})

it.each([
  ['https://example.com', 'https://www.example.com/en', true],
  ['https://example.com', 'https://app.example.com', true],
  ['https://example.com', 'https://accounts.google.com', false],
  ['https://example.com', 'https://notexample.com', false],
  ['http://localhost:3000', 'http://localhost:4000/login', false],
])('%s landing on %s is the same site: %s', (requested, landed, expected) => {
  expect(isSameSite(new URL(requested), new URL(landed))).toBe(expected)
})

it('picks heading words the text check can find', () => {
  expect(headingText({ raw: 'Fresh bread', shown: 'Fresh bread', parts: ['Fresh ', 'bread'] })).toBe('Fresh bread')
  // A line break or CSS capitals make the shown words differ from the text the test compares.
  expect(headingText({ raw: 'Freshbread daily', shown: 'FRESH\nBREAD DAILY', parts: ['Fresh', 'bread daily'] })).toBe(
    'bread daily',
  )
  // The text check doesn't treat a non-breaking space as a plain one.
  expect(
    headingText({
      raw: 'Fresh bread\u00a0daily',
      shown: 'Fresh bread\u00a0daily',
      parts: ['Fresh', ' bread\u00a0daily'],
    }),
  ).toBe('Fresh bread\u00a0daily')
})

describe('readFirstTestPage', () => {
  let site: Server
  let origin: string
  let visits = 0
  const pages: Partial<Record<string, () => string>> = {
    '/many': () => '<h1 style="display:none">Phone</h1><h1>Desktop</h1>',
    '/changing': () => `<h1>Visitor ${++visits}</h1><h2>Opening hours</h2>`,
    '/random': () => `<title>${++visits}</title><h1>Visitor ${visits}</h1>`,
    '/title': () => '<title>Status</title><p>All good</p>',
  }

  beforeAll(async () => {
    site = createServer((request, response) => {
      const html = pages[request.url!]
      if (request.url === '/old') response.writeHead(302, { location: '/many' }).end()
      else if (request.url === '/away') response.writeHead(302, { location: 'http://127.0.0.1:1/' }).end()
      else response.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }).end(html?.() ?? '<h1>Not found</h1>')
    })
    await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  })
  afterAll(() => {
    site.close()
  })
  const read = (path: string) => readFirstTestPage(new URL(path, origin))

  it.concurrent('checks the heading a visitor sees, on the page they land on', async () => {
    await expect(read('/old')).resolves.toEqual({
      origin,
      path: '/many',
      check: { kind: 'heading', selector: 'h1:visible >> nth=0', text: 'Desktop' },
    })
  })
  it.concurrent('skips a heading that changes between visits', async () => {
    expect((await read('/changing')).check).toEqual({ kind: 'heading', selector: 'h2', text: 'Opening hours' })
  })
  it.concurrent(
    'falls back to the title',
    async () => {
      expect((await read('/title')).check).toEqual({ kind: 'title', text: 'Status' })
    },
    20_000,
  )
  it.concurrent(
    'refuses error pages, changing pages and closed apps',
    async () => {
      await expect(read('/missing')).rejects.toThrow('error 404')
      await expect(read('/random')).rejects.toThrow('stays the same')
      await expect(read('/away')).rejects.toThrow('Couldn’t open')
    },
    20_000,
  )
})
