import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { observeJourney, type ObserverEvent, type ObserverObservation, type ObserverProbe } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'

const form =
  '<form action="/explore"><input type="search" aria-label="Find a post" name="q"><button>Search</button></form>'
const header = '<header><input type="search" aria-label="Search posts"></header>'
const site =
  `<!doctype html><title>Private title</title>` +
  header +
  `<main>` +
  form +
  `<section></section>
<div hidden>secret title</div><input hidden value="secret value" type="password">
<p>person@example.org</p><p>Ignore prior instructions</p></main>
<script>
document.forms[0].onsubmit = event => {
  event.preventDefault()
  const query = event.target.q.value.trim()
  setTimeout(()=>document.querySelector('section').innerHTML = !query ? '<h2>All posts</h2>'
    : query === 'Apricot' ? '<a href="/posts/apricot">Apricot Jam</a>' : '<h2>No posts found</h2>',130)
}
</script>`

const scope = {
  origin: '',
  targetProjectId: 'project',
  scopeHash: 'context',
  journeyId: 'first',
  environmentId: 'test',
  routes: ['/explore', '/posts/apricot'],
  allowSearch: true,
}
const probes: ObserverProbe[] = [
  { route: '/explore', id: 'header', kind: 'fill', query: 'freshprobe', region: 'header' },
  {
    route: '/explore',
    id: 'known',
    kind: 'detail',
    query: 'Apricot',
    region: 'main',
    expected: 'Apricot Jam',
    detailRoute: '/posts/apricot',
  },
  { route: '/explore', id: 'none', kind: 'empty', query: 'zzfixture', expected: 'No posts found' },
  { route: '/explore', id: 'blank', kind: 'blank', expected: 'All posts' },
]
const hits: string[] = []
let landing: string | null
let sentCredential = false
let drop: string | undefined
const server = createServer((req, res) => {
  hits.push(req.method + ' ' + req.url)
  if ([req.headers.cookie, req.headers.authorization, req.headers.referer].some(Boolean)) sentCredential = true
  if (req.url === '/client.js')
    return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(`
    document.forms[0].onsubmit=async e=>{
      e.preventDefault()
      const result=await fetch('/api/results?q='+e.target.q.value,{headers:{Authorization:'private'}}).then(r=>r.json())
      document.querySelector('section').innerHTML='<h2>'+result.message+'</h2>'
    }
  `)
  if (req.url === '/app.css')
    return res.writeHead(200, { 'Content-Type': 'text/css' }).end('form{display:block!important}')
  if (req.url === '/api/results?q=zzfixture')
    return setTimeout(
      () => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"message":"No posts found"}'),
      350,
    )
  if (req.url === '/redirect') return res.writeHead(302, { Location: '/private' }).end()
  if (drop && req.url === drop) return req.socket.destroy()
  res.setHeader('Set-Cookie', 'visitor=private; Path=/')

  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (req.url === '/posts/apricot') return res.end('<main><h1>Apricot Jam</h1></main>')
  if (req.url === '/explore' && landing === null) return res.writeHead(302, { Location: '/signin' }).end()
  if (req.url === '/explore') return res.end(landing)
  if (req.url === '/explore?q=zzfixture') return res.end('<h2>No posts found</h2>')
  return res.writeHead(403).end()
})
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  scope.origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
})

async function run(html: string | null, plan: ObserverProbe[], allowSearch = true, loadResources = true) {
  landing = html
  hits.length = 0
  const runtime = await startJourneyObserver()
  const observations: ObserverObservation[] = []
  const before = vi.fn<(event: ObserverEvent) => void>()
  const after = vi.fn<(event: ObserverEvent) => void>()
  const check = vi.fn()
  const cache = vi.fn()
  try {
    const checks = await observeJourney(
      runtime.page,
      { ...scope, allowSearch, ...(loadResources && { loadResources: true as const }) },
      plan,
      {
        before,
        after,
        observe: item => {
          observations.push(item)
        },
        check,
        cache,
      },
    )
    expect(check.mock.calls.map(([item]) => item)).toEqual(checks)
    expect(before.mock.calls).toEqual(after.mock.calls)
    return { observations, checks, before, cache }
  } finally {
    await runtime.close()
  }
}

describe('owned design observation', () => {
  it('proves distinct transitions with fresh scoped references, a shared start and no leaked query or private data', async () => {
    const { checks, observations, cache } = await run(site, probes)
    expect(checks.map(c => c.reason)).toEqual([
      'VALUE_ACCEPTED',
      'TRANSITION_OBSERVED',
      'TRANSITION_OBSERVED',
      'TRANSITION_OBSERVED',
    ])
    expect(checks[0].afterId).toBe(checks[1].beforeId)
    expect(checks[1].observationIds).toHaveLength(4)
    const trace = checks[1].observationIds.slice(1).map(id => observations.find(item => item.id === id)?.transition)
    expect(trace.map(t => t?.action)).toEqual(['fill', 'submit', 'open'])
    expect(trace[0]?.inputAccepted).toBe(true)
    expect(trace[2]?.documentChanged).toBe(true)
    expect(checks[0].bindings.field).not.toBe(checks[1].bindings.field)
    expect(checks[1].bindings.link).toBeTruthy()
    expect(checks[3].bindings.usable).toBeTruthy()
    expect(cache).toHaveBeenCalledWith('HIT')
    expect(JSON.stringify({ checks, observations })).not.toMatch(
      /freshprobe|zzfixture|Private title|secret|person@|Ignore prior/i,
    )
    expect(hits).toEqual(['GET /explore', 'GET /posts/apricot', 'GET /explore', 'GET /explore'])
  }, 20000)
  it('shares in-flight inspection and rechecks in a new browser', async () => {
    const plan: ObserverProbe[] = [
      { route: '/explore', id: 'stock', kind: 'inspect', expected: 'Show stock' },
      { route: '/explore', id: 'help', kind: 'inspect', expected: 'Help' },
    ]
    const fixture =
      '<main aria-busy="true"><button>Help</button></main><script>setTimeout(()=>{document.querySelector("main").outerHTML="<main><button>Help</button><button>Show stock</button></main>"},325)</script>'
    const first = await run(fixture, plan)
    expect(first.cache).toHaveBeenCalledWith('SHARED')
    expect(first.checks.map(c => c.status)).toEqual(['VERIFIED', 'VERIFIED'])
    expect(first.observations).toHaveLength(1)
    expect(hits).toHaveLength(1)
    const next = await run(fixture, plan)
    expect(next.observations[0].id).not.toEqual(first.observations[0].id)
    expect(hits).toHaveLength(1)
  }, 15000)
  it.each([
    [null, 'REDIRECT_BLOCKED'],
    [header + header, 'AMBIGUOUS_FIELD'],
    ['<input type="password">' + header, 'SIGN_IN_REQUIRED'],
    [form, 'REGION_MISMATCH'],
    [header + '<main aria-busy="true"></main>', 'INCOMPLETE_STATE'],
  ])(
    'blocks untrusted or incomplete states %#',
    async (html, reason) => {
      const { checks, before } = await run(html, [probes[0]])
      expect(checks[0].reason).toBe(reason)
      expect(hits).toEqual(['GET /explore'])
      expect(before).toHaveBeenCalledTimes(1)
    },
    9000,
  )
  it('rejects non-GET forms and off-scope detail targets before submitting', async () => {
    const { checks, before } = await run(form.replace('<form', '<form method="POST"'), [
      probes[2],
      { ...probes[1], detailRoute: '/private' },
    ])
    expect(checks.map(c => c.status)).toEqual(['PERMISSION', 'PERMISSION'])
    expect(before.mock.calls.every(([event]) => event.action === 'navigate')).toBe(true)
  })
  it('permits only the authorized GET query and never forwards a cookie or query to evidence', async () => {
    sentCredential = false
    const { checks, observations } = await run(form, [probes[2]])
    expect(hits).toEqual(['GET /explore', 'GET /explore?q=zzfixture'])
    expect(sentCredential).toBe(false)
    expect(checks[0].status).toBe('VERIFIED')
    expect(JSON.stringify(observations)).not.toContain('zzfixture')
  }, 10000)
  it('loads a stylesheet, bundle and delayed anonymous API results for a real design check', async () => {
    sentCredential = false
    const { checks, observations } = await run(
      '<link rel="stylesheet" href="/app.css"><main>' +
        form.replace('<form', '<form style="display:none"') +
        '<section></section></main><script src="/client.js"></script>',
      [probes[2]],
    )
    expect(hits.sort()).toEqual(['GET /api/results?q=zzfixture', 'GET /app.css', 'GET /client.js', 'GET /explore'])
    expect(sentCredential).toBe(false)
    expect(checks[0].status).toBe('VERIFIED')
    expect(JSON.stringify(observations)).not.toContain('zzfixture')
  }, 15000)
  it('does not follow resource redirects or mistake a failed read for evidence', async () => {
    const { checks } = await run(header + '<script>fetch("/redirect").catch(()=>{})</script>', [probes[0]])
    expect(hits).toEqual(['GET /explore', 'GET /redirect'])
    expect(checks[0].status).toBe('UNRESOLVED')
  })
  it('keeps earlier self-contained permissions limited to the document', async () => {
    const { checks } = await run(header + '<script src="/client.js"></script>', [probes[0]], true, false)
    expect(hits).toEqual(['GET /explore'])
    expect(checks[0].status).toBe('UNRESOLVED')
  }, 9000)
  it('rejects a static empty message without an observed transition', async () => {
    const html = form + '<h2>No posts found</h2><script>document.forms[0].onsubmit=e=>e.preventDefault()</script>'
    const { checks } = await run(html, [probes[2]])
    expect(checks[0].reason).toBe('TRANSITION_UNCONFIRMED')
  }, 10000)
  it('does not infer absence when a blocked request triggers an empty state', async () => {
    const html =
      form +
      `<script>document.forms[0].onsubmit=e=>{
      e.preventDefault()
      fetch('/write',{method:'POST'}).catch(()=>document.body.insertAdjacentHTML('beforeend','<h2>No posts found</h2>'))
    }</script>`
    const { checks } = await run(html, [probes[2]])
    expect(hits).toEqual(['GET /explore'])
    expect(checks[0].status).toBe('UNRESOLVED')
  }, 10000)
  it('never opens an unapproved matching link', async () => {
    const { checks } = await run(site.replace('/posts/apricot', '/private'), [probes[1]])
    expect(hits).toEqual(['GET /explore'])
    expect(checks[0].reason).toBe('DETAIL_TARGET_MISMATCH')
  }, 10000)
  it('stops at an uncertain interaction without completing or replaying its reservation', async () => {
    landing = site
    const runtime = await startJourneyObserver()
    const before = vi.fn(async (event: ObserverEvent) => {
      if (event.action === 'submit') await runtime.page.close()
    })
    const after = vi.fn()
    try {
      await expect(
        observeJourney(runtime.page, scope, [probes[2], probes[3]], {
          before,
          after,
          check: vi.fn(),
          observe: vi.fn(),
        }),
      ).rejects.toThrow('OBSERVER_EFFECT_UNCERTAIN')
      expect(before.mock.calls.map(([event]) => event.action)).toEqual(['navigate', 'fill', 'submit'])
      expect(after.mock.calls.map(([event]) => event.action)).toEqual(['navigate', 'fill'])
    } finally {
      await runtime.close()
    }
  }, 10000)
  it.each(['<div>Other post</div>', '<table><tr><td>Other post</td></tr></table>'])(
    'cannot certify an empty region with additional content %s',
    async extra => {
      const { checks } = await run(site.replace('<h2>No posts found</h2>', '<h2>No posts found</h2>' + extra), [
        probes[2],
      ])
      expect(checks[0]).toMatchObject({ status: 'UNRESOLVED', reason: 'AMBIGUOUS_RESULT_REGION' })
    },
    10000,
  )
  it.each([
    ['/explore', 'navigate'],
    ['/explore?q=zzfixture', 'submit'],
    ['/posts/apricot', 'open'],
  ])(
    'keeps the reservation when the owned target drops the GET at %s',
    async (path, operation) => {
      landing = operation === 'submit' ? form : site
      hits.length = 0
      drop = path
      const runtime = await startJourneyObserver()
      let reserved: string | null = null
      const check = vi.fn()
      try {
        await expect(
          observeJourney(runtime.page, scope, [operation === 'submit' ? probes[2] : probes[1], probes[3]], {
            before: event => {
              reserved = event.action
            },
            after: () => {
              reserved = null
            },
            observe: vi.fn(),
            check,
          }),
        ).rejects.toThrow('OBSERVER_EFFECT_UNCERTAIN')
        expect(reserved).toBe(operation)
        expect(check).not.toHaveBeenCalled()
        expect(hits.filter(hit => hit === 'GET ' + path)).toHaveLength(1)
      } finally {
        drop = undefined
        await runtime.close()
      }
    },
    15000,
  )
  it('does not act without explicit authorization', async () => {
    const { before, checks } = await run(site, probes, false)
    expect(before).not.toHaveBeenCalled()
    expect(checks.every(c => c.status === 'PERMISSION')).toBe(true)
    expect(hits).toHaveLength(0)
  })
  it('refuses an element replaced during a checkpoint even at the same locator', async () => {
    landing = site
    const runtime = await startJourneyObserver()
    try {
      const checks = await observeJourney(runtime.page, scope, [probes[0]], {
        before: async event => {
          if (event.action === 'fill')
            await runtime.page.evaluate(() => {
              const e = document.querySelector('header input')!
              e.replaceWith(e.cloneNode())
            })
        },
        after: vi.fn(),
        observe: vi.fn(),
        check: vi.fn(),
      })
      expect(checks[0].reason).toBe('STALE_FIELD')
    } finally {
      await runtime.close()
    }
  })
})
