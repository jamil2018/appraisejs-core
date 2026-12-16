import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { manageExplorationSession, projectDocumentReader, projectSession } from './project-exploration-session'
import { trustedHumanCoordinatorSession as human } from './quality-journey-coordinator-session'
import { inspectAnalysisPage } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { readingPath } from './journey-reading-path'

it('filters action links before requesting a page', () => {
  for (const path of [
    '/logout',
    '/log-out',
    '/account/delete',
    '/unsubscribe',
    '/resetPassword',
    '/delete-item',
    '/admin/revoke',
  ])
    expect(readingPath(path)).toBe(false)
  expect(readingPath('/catalog/products')).toBe(true)
})
it('reuses only a confirmed project session for document reads, with no credentials in scripts or observations', async () => {
  const hits: string[] = []
  const server = createServer((req, res) => {
    const signed = req.headers.cookie === 'fixture=local'
    hits.push([req.method, req.url, signed].join(' '))
    if (req.url === '/') res.setHeader('Set-Cookie', 'fixture=local; HttpOnly; SameSite=Strict; Path=/')
    if (req.url === '/image') return res.writeHead(200, { 'Content-Type': 'text/css' }).end('body{}')
    if (req.url === '/catalog' && !signed) return res.writeHead(401).end()
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        req.url === '/'
          ? '<main>Fixture</main>'
          : '<link rel="stylesheet" href="/image"><header><a href="/catalog/products">Products</a><a href="/catalog?token=private">Private</a><a href="/other">Hidden</a></header><main><button>Filter</button><p>Private user name</p></main>',
      )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const scope = { baseUrl: origin + '/', environmentId: 'env', scopeVersion: 1 }
  const launch = chromium.launch.bind(chromium)
  const headless = vi.spyOn(chromium, 'launch').mockImplementation(opts => launch({ ...opts, headless: true }))
  try {
    const publicPage = await startJourneyObserver()
    try {
      await expect(
        inspectAnalysisPage(
          publicPage.page,
          {
            journeyId: 'first',
            targetProjectId: 'project',
            environmentId: 'env',
            scopeHash: 'hash',
            origin,
            routes: ['/catalog'],
            allowSearch: false,
          },
          '/catalog',
          [],
        ),
      ).rejects.toThrow('SIGN_IN_REQUIRED')
    } finally {
      await publicPage.close()
    }
    const session = await manageExplorationSession(human, 'project', scope, 'open')
    expect(session?.ready).toBe(false)
    const grant = { ...scope, sessionId: session!.id }
    const readDocument = projectDocumentReader('project', grant, '/catalog')
    await expect(readDocument(origin + '/catalog')).rejects.toThrow('SESSION_CHANGED')
    await manageExplorationSession(human, 'project', scope, 'approve', session!.id)
    expect(projectSession('project', grant)?.ready).toBe(true)
    expect(projectSession('other', grant)).toBeUndefined()
    expect(projectSession('project', { ...grant, scopeVersion: 2 })).toBeUndefined()
    await expect(readDocument(origin + '/logout')).rejects.toThrow('SESSION_CHANGED')
    // A signed-in page may return the exact approved route only.
    const cases = [
      { journeyId: 'first', routes: ['/catalog', '/products', '/catalog/products'], expected: ['/catalog/products'] },
      { journeyId: 'second', routes: ['/catalog', '/products'], expected: [] },
    ]
    for (const { journeyId, routes, expected } of cases) {
      const observer = await startJourneyObserver()
      try {
        const result = await inspectAnalysisPage(
          observer.page,
          {
            journeyId,
            targetProjectId: 'project',
            environmentId: 'env',
            scopeHash: 'hash',
            origin,
            routes,
            allowSearch: false,
          },
          '/catalog',
          ['Filter', 'Products'],
          'analysis',
          { extended: true, collectExamples: true, readDocument },
        )
        expect(result?.links).toEqual(expected)
        expect(result?.partial).toBe(false)
        expect(result?.examples).toBeUndefined()
        expect(result?.controls.some(c => c.name === 'Filter')).toBe(true)
        expect(JSON.stringify(result)).not.toMatch(/fixture=|private|hidden|token/i)
      } finally {
        await observer.close()
      }
    }
    expect(hits.filter(h => h.endsWith('true'))).toEqual(['GET /catalog true', 'GET /catalog true'])
    expect(hits).toContain('GET /image false')
    await manageExplorationSession(human, 'project', scope, 'disconnect', session!.id)
    await expect(readDocument(origin + '/catalog')).rejects.toThrow('SESSION_CHANGED')
  } finally {
    headless.mockRestore()
    const current = projectSession('project', scope)
    if (current) await manageExplorationSession(human, 'project', scope, 'disconnect', current.id)
    server.close()
  }
}, 30000)

it('asks for access for protected intent or a sign-in response, without confusing public visits with login tests', async () => {
  const { needsSignedInExploration } = await import('./analysis-browser')
  const { readOnlyLoginChallenge } = await import('../../../packages/cucumber-runtime/src/verified-navigation')
  for (const brief of ['Test my profile', 'Check orders after logging in', 'Browse as an authenticated user'])
    expect(needsSignedInExploration(brief)).toBe(true)
  for (const brief of ['Test search', 'Check the login page', 'Search while logged out', 'Guest landing page'])
    expect(needsSignedInExploration(brief)).toBe(false)
  expect(readOnlyLoginChallenge(401)).toBe(true)
  expect(readOnlyLoginChallenge(302, '/account/sign-in')).toBe(true)
  expect(readOnlyLoginChallenge(302, '/home')).toBe(false)
  expect(readOnlyLoginChallenge(403)).toBe(false)
})
