import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import type { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { checkScenarioPages } from './scenario-page-check'

const receipts = vi.hoisted(() => vi.fn())
vi.mock('./quality-journey-discovery-browser-service', () => ({ readInternalScoutEvidence: receipts }))

it('checks only the anonymous page in the accepted inspection, includes API-rendered controls and never submits a search', async () => {
  const requests: string[] = []
  let partial = false
  const server = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url)
    if (req.url === '/library') {
      res.writeHead(307, { location: '/signin' }).end()
    } else if (req.url === '/missing.jpg' || req.url === '/api/extra') {
      res.writeHead(404).end()
    } else if (req.url === '/api/ready') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ready":true}')
    } else {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<!doctype html><title>Private title</title><header></header><main>Private content</main>${partial ? '<img src="/missing.jpg"><section aria-busy="true"></section>' : ''}
    <script>
    // Next.js loads other links in the background. Their sign-in redirects
    // do not describe the state of the approved document.
    fetch('/library',{headers:{RSC:'1','Next-Router-Prefetch':'1','Next-Router-Segment-Prefetch':'/_tree'}}).catch(()=>{})
    ${partial ? "fetch('/api/extra',{headers:{RSC:'1'}}).catch(()=>{})" : ''}
    fetch('/api/ready').then(r=>r.json()).then(data=>{
       if(data.ready)document.querySelector('header').innerHTML='<form action="/search"><input placeholder="Search..." name="q"></form>'
    })</script>`)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const target = { targetProjectId: 'project', journeyId: 'journey' }
    const env = { id: 'env', credentialState: 'NONE', scopeVersion: 1, baseUrl: origin }
    const ref = { artifactId: 'accepted', contentHash: 'hash' }
    const revision = {
      ...target,
      status: 'COMPLETED',
      cycleId: 'cycle',
      scoutScopeJson: JSON.stringify({
        environmentIds: ['env'],
        environmentBindings: [{ environmentId: 'env', targetOrigin: origin, scopeVersion: 1 }],
      }),
      targetObservationJson: JSON.stringify({ evidenceReceipts: [ref] }),
    }
    const lookup = vi.fn(async () => ({
      stateHash: 'state',
      activeCycleId: 'cycle',
      activeDiscoveryRevision: revision,
    }))
    const client = {
      qualityJourney: { findFirst: lookup },
      environment: { findFirst: async () => env },
    } as unknown as PrismaClient
    receipts.mockResolvedValue([
      { ...ref, environmentId: 'env', routeId: '/', facts: [origin, 'The page header has a visible search field.'] },
      { ...ref, environmentId: 'env', routeId: '/not-approved', contentHash: 'other' },
    ])
    const review = { expectedStateHash: 'state', expectedReviewHash: 'review' }
    for (let attempt = 0; attempt < 2; attempt++) {
      const saved = await checkScenarioPages(client, target)
      expect(saved).toMatchObject([{ path: '/', capturedFacts: ['The page header has a visible search field.'] }])
      expect(JSON.stringify(saved)).not.toContain(origin)
    }
    expect(requests).toEqual([])
    const check = checkScenarioPages(client, { ...target, review })
    expect(checkScenarioPages(client, { ...target, review })).toBe(check)
    const pages = await check
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          targetProjectId: 'project',
          stage: 'SCENARIO_REVIEW',
          stateHash: 'state',
          activeScenarioPortfolioRevision: { reviewHash: 'review' },
        }),
      }),
    )
    expect(receipts).toHaveBeenCalledWith(revision, client, true)
    expect(pages?.[0]?.controls).toContainEqual(
      expect.objectContaining({ role: 'searchbox', region: 'header', enabled: true }),
    )
    expect(JSON.stringify(pages)).not.toContain('Private')
    expect(requests).toEqual(['GET /', 'GET /api/ready'])
    expect(pages?.[0]?.issue).toBeNull()
    expect(pages?.[0]?.limitations).toEqual([])
    partial = true
    const retry = await checkScenarioPages(client, { ...target, review })
    expect(retry?.[0]).toMatchObject({
      observed: true,
      issue: 'PARTIAL',
      limitations: ['data', 'image', 'loading'],
      controls: expect.arrayContaining([expect.objectContaining({ role: 'searchbox', region: 'header' })]),
    })
    expect(requests.slice(2).sort()).toEqual(
      Array(3).fill(['GET /', 'GET /api/extra', 'GET /api/ready', 'GET /missing.jpg']).flat().sort(),
    )
    env.scopeVersion++
    expect(await checkScenarioPages(client, target)).toBeUndefined()
    env.scopeVersion--
    env.credentialState = 'CONFIGURED'
    expect(await checkScenarioPages(client, target)).toBeUndefined()
    env.credentialState = 'NONE'
    receipts.mockResolvedValue([])
    expect(await checkScenarioPages(client, target)).toBeUndefined()
    expect(requests).toHaveLength(14)
  } finally {
    server.close()
    server.closeAllConnections()
  }
}, 30000)
