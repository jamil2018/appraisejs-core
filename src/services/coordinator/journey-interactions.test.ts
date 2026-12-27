import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { expect, it, beforeAll, afterAll } from 'vitest'
import { observeJourney, inspectAnalysisPage, type ObserverProbe } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { designPlan } from './journey-design-gates'
import { guardVerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'
import { automaticChecks } from './journey-design-automatic'

const hits: string[] = []
let html = ''
let currentReference = ''
const servedActions: string[] = []
const server = createServer((req, res) => {
  hits.push(req.method + ' ' + req.url)
  const path = req.url?.split('?')[0]
  if (path === '/main.js')
    return res
      .writeHead(200, { 'content-type': 'application/javascript' })
      .end(
        'const client={createServerReference(id){return id}}; const current = client.createServerReference("' +
          currentReference +
          '",client.callServer,void 0,client.findSourceMapURL,"findBooks");',
      )
  if (req.method === 'POST' && req.headers['next-action']) {
    servedActions.push(String(req.headers['next-action']))
    return res.writeHead(200, { 'content-type': 'text/x-component' }).end('0:{"a":"$@1"}\n1:[]\n')
  }
  if (path === '/catalog/search' && req.method === 'POST') {
    let body = ''
    req.on('data', chunk => {
      body += chunk
    })
    req.on('end', () =>
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          title: ['{"query":"New catalog"}', 'q=New+catalog'].includes(body) ? 'New catalog' : 'Wrong',
        }),
      ),
    )
    return
  }
  if (req.headers.rsc === '1' && path?.startsWith('/search/Structured')) {
    const value = path.slice('/search/'.length)
    const searchQuery = value === 'StructuredWrong' ? 'Other' : value
    const results = value === 'StructuredNonEmpty' ? [{ title: 'Article' }] : []
    res
      .writeHead(200, { 'content-type': 'text/x-component' })
      .end(
        (value === 'StructuredOrphan' ? '0:{}' : '0:{"f":["$L6"]}') +
          '\n6:' +
          JSON.stringify(['$', '$L10', null, { searchQuery, results }]),
      )
    return
  }
  if (req.headers.rsc === '1') {
    res
      .writeHead(200, { 'content-type': 'text/x-component' })
      .end(
        path === '/search/Missing' || path === '/'
          ? '0:["$","h2",null,{"children":"No posts found"}]'
          : path === '/search/Other'
            ? '0:{"translation":"No posts found"}'
            : 'New catalog',
      )
    return
  }
  res
    .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    .end(path === '/' ? html : '<main><article><h2>New catalog</h2></article></main>')
})
const scope = {
  origin: '',
  environmentId: 'env',
  journeyId: 'j',
  targetProjectId: 'p',
  scopeHash: 's',
  routes: ['/'],
  allowSearch: true,
  loadResources: true as const,
}
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  scope.origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
})

const search: ObserverProbe = {
  id: 'search',
  kind: 'search',
  route: '/',
  region: 'header',
  fieldName: 'Search posts',
  query: 'New catalog',
  expected: 'New catalog',
}
const activate: ObserverProbe = {
  id: 'a',
  kind: 'activate',
  targetRole: 'button',
  route: '/',
  region: 'main',
  fieldName: 'Latest',
  expected: 'New catalog',
}
const filter: ObserverProbe = {
  ...activate,
  kind: 'type',
  targetRole: 'textbox',
  fieldName: 'Filter products',
  query: 'Cedar',
}
const clientSearch = `<header><input role="searchbox" aria-label="Search posts"></header>
<main><article><h2>New catalog</h2></article><article><h2>Other</h2></article></main>
<script>
const input=document.querySelector('input')
input.oninput=()=>setTimeout(()=>fetch('/',{method:'POST',headers:{'next-action':'opaque'},body:'ignored'}).catch(()=>{}),35)
input.onkeydown=async event=>{
 if(event.key!=='Enter') return
 const path='/search/'+encodeURIComponent(input.value)
 const text=await fetch(path+'?_rsc=abc',{headers:{RSC:'1'}}).then(r=>r.text())
 history.pushState(null,'',path)
 document.querySelector('main').innerHTML='<article><h2>'+text+'</h2></article>'
}
</script>`
// Query libraries retry a failed suggestion against the destination while the
// router commits the results. This must never send the write or poison the GET.
function retrySuggestion(body = 'ignored', action = 'opaque') {
  return clientSearch.replace(
    ' history.pushState',
    " await fetch(path,{method:'POST',headers:{'next-action':'" +
      action +
      "'},body:'" +
      body +
      "'}).catch(()=>{})\n history.pushState",
  )
}
const tab = `<main><button role="tab" onclick="document.querySelector('output').textContent='New catalog'">Latest</button><output></output></main>`
const type = `<main><input type="text" aria-label="Filter products" oninput="document.querySelector('output').textContent=this.value==='Cedar'?'New catalog':''"><output></output></main>`
async function verify(probe: ObserverProbe) {
  const browser = await startJourneyObserver()
  try {
    return (
      await observeJourney(browser.page, scope, [probe], { before() {}, after() {}, observe() {}, check() {} })
    )[0]
  } finally {
    await browser.close()
  }
}
type SearchBindings = Awaited<ReturnType<typeof verify>>['bindings']
async function replay(
  probe: ObserverProbe,
  bindings: SearchBindings,
  setup?: { probe: ObserverProbe; bindings: SearchBindings },
) {
  const { page, close } = await startJourneyObserver()
  try {
    const plan = (probe: ObserverProbe, bindings: SearchBindings) =>
      designPlan(scope.origin, {
        id: 'v',
        claimRevisionId: 'c',
        observationId: 'o',
        evidenceHash: 'h',
        probe: { ...probe, requirementIds: ['r'] },
        bindings,
      }).steps
    const initial = setup ? plan(setup.probe, setup.bindings).flatMap(s => s.actions) : []
    const steps = [
      ...initial,
      ...plan(probe, bindings)
        .slice(setup ? 1 : 0)
        .flatMap(s => s.actions),
    ]
    const guard = await guardVerifiedRun(page, {
      ...probe,
      origin: scope.origin,
      caseId: 'case',
      bindings,
      ...(setup && {
        searchSetup: {
          query: setup.probe.query!,
          expected: setup.probe.expected!,
          bindings: setup.bindings,
          operationCount: initial.length,
        },
      }),
      loadResources: true,
      operations: steps.map(s => s.id),
    })
    for (const [index, op] of steps.entries()) {
      await guard.before(index)
      const target = op.css ? page.locator(op.css) : undefined
      if (op.id === 'browser.navigation.goto') await page.goto(scope.origin + '/')
      if (op.id === 'browser.mouse.click') await target!.click()
      if (op.id === 'browser.forms.fill') await target!.fill(String(op.parameters!.value))
      if (op.id === 'browser.keyboard.press.key.on.element') await target!.press('Enter')
      if (op.id === 'browser.assertions.value') expect(await target!.inputValue()).toBe(op.parameters!.value)
      if (op.id === 'browser.element.property.assertion.assert.element.count')
        expect(await target!.count()).toBe(op.parameters!.expected)
      if (op.id === 'browser.text.assertion.assert.element.equals.text')
        expect(await target!.innerText()).toBe(op.parameters!.elementText)
      await guard.after(index)
    }
    guard.complete()
  } finally {
    await close()
  }
}
it('checks a second search from the first result page and refuses stale results', async () => {
  const probe = { ...search, pressEnter: true as const }
  const empty = { ...probe, kind: 'empty' as const, query: 'Missing', expected: 'No posts found' }
  html = clientSearch
    .replace("fetch('/',", 'fetch(location.pathname,')
    .replace(
      "='<article><h2>'+text+'</h2></article>'",
      "=input.value==='Missing' ? '<section><h2>No posts found</h2></section>' : '<article><h2>'+text+'</h2></article>'",
    )
  const first = await verify(empty)
  const second = await verify(probe)
  expect(first.status, first.reason).toBe('VERIFIED')
  expect(second.status, second.reason).toBe('VERIFIED')
  hits.length = 0
  const setup = { probe: empty, bindings: first.bindings }
  await replay(probe, second.bindings, setup)
  expect(hits.filter(h => h === 'GET /')).toHaveLength(1)
  expect(hits.some(h => h.startsWith('GET /search/Missing'))).toBe(true)
  expect(hits.some(h => h.startsWith('GET /search/New%20catalog'))).toBe(true)
  expect(hits.every(h => h.startsWith('GET '))).toBe(true)
  servedActions.length = 0
  currentReference = '3'.repeat(42)
  html =
    '<script src="/main.js"></script>' +
    html
      .replace("'next-action':'opaque'", "'next-action':current")
      .replace("body:'ignored'", 'body:JSON.stringify([input.value])')
  await replay(probe, second.bindings, setup)
  expect(servedActions).toEqual([currentReference, currentReference])
  html = html.replace("input.value==='Missing'", 'true')
  await expect(replay(probe, second.bindings, setup)).rejects.toThrow(
    /The exact text "New catalog" was not on the page/,
  )
}, 25000)
it.each([
  {
    name: 'JS search with Next suggestions and client-side results',
    probe: search,
    content: clientSearch,
    destination: '/search/New%20catalog',
  },
  {
    name: 'suggestion retry on the authorized results page',
    probe: search,
    content: retrySuggestion(),
    destination: '/search/New%20catalog',
  },
  {
    name: 'a keyboard search trimmed by the app',
    probe: { ...search, query: 'The case for a slower kitchen'.repeat(3).slice(0, 79) + ' ' },
    content: clientSearch.replace('encodeURIComponent(input.value)', 'encodeURIComponent(input.value.trim())'),
    destination: '/search/' + encodeURIComponent('The case for a slower kitchen'.repeat(3).slice(0, 79)),
  },
  {
    name: 'nested catalog result path',
    probe: search,
    content: clientSearch.replace("'/search/'", "'/library/results/'"),
    destination: '/library/results/New%20catalog',
  },
  {
    name: 'a site-specific search form and field',
    probe: search,
    content:
      '<header><form action="/catalog"><input name="keyword" type="search" aria-label="Search posts"></form></header>',
    destination: '/catalog?keyword=New+catalog',
  },
  {
    name: 'native separate results route',
    probe: search,
    content: '<header><form action="/results"><input name="q" type="search" aria-label="Search posts"></form></header>',
    destination: '/results?q=New+catalog',
  },
  {
    name: 'filter with public punctuation',
    probe: { ...filter, query: 'Today’s Picks – Spring' },
    content: type.replace('Cedar', 'Today’s Picks – Spring'),
  },
  {
    name: 'non-submitting tab in form',
    probe: activate,
    content: tab.replace('<button', '<form><button type="button"').replace('</button>', '</button></form>'),
  },
  {
    name: 'client-side button navigation',
    probe: activate,
    content: tab.replace('document.querySelector', "history.pushState({},'', '/catalog');document.querySelector"),
    destination: '/catalog',
  },
  {
    name: 'public link with a custom filter',
    probe: { ...activate, targetRole: 'link' as const },
    content: '<main><a href="/catalog?rating=4&facet=green">Latest</a></main>',
    destination: '/catalog?rating=4&facet=green',
  },
  {
    name: 'link with a filter parameter',
    probe: { ...activate, targetRole: 'link' as const },
    content: '<main><a href="/catalog?sort=latest">Latest</a></main>',
    destination: '/catalog?sort=latest',
  },
  { name: 'local tab', probe: activate, content: tab },
  { name: 'text filter', probe: filter, content: type },
  {
    name: 'link navigation',
    probe: { ...activate, targetRole: 'link' as const },
    content: '<main><a href="/catalog">Latest</a></main>',
    destination: '/catalog',
  },
])(
  'designs, rechecks and replays $name',
  async ({ probe, content, destination }) => {
    html = content
    hits.length = 0
    const design = await verify(probe)
    expect(design.reason).not.toBe('UNAPPROVED_SUBMISSION')
    expect(design.status, design.reason).toBe('VERIFIED')
    expect(design.bindings.destination).toBe(destination)
    const recheck = await verify(probe)
    expect(recheck.status, recheck.reason).toBe('VERIFIED')
    expect(recheck.bindings).toEqual(design.bindings)
    await replay(probe, design.bindings)
    expect(hits.every(h => h.startsWith('GET '))).toBe(true)
  },
  25000,
)

it('resolves the current search action again after a deployment without changing the approved scenario', async () => {
  html =
    '<script src="/main.js"></script>' +
    clientSearch
      .replace("'next-action':'opaque'", "'next-action':current")
      .replace("body:'ignored'", 'body:JSON.stringify([input.value])')
  servedActions.length = 0
  currentReference = '1'.repeat(42)
  const check = await verify(search)
  expect(check.status, check.reason).toBe('VERIFIED')
  currentReference = '2'.repeat(42)
  await replay(search, check.bindings)
  expect(servedActions).toEqual(['1'.repeat(42), '2'.repeat(42)])
}, 25000)

it.each(['application/json', 'application/x-www-form-urlencoded'])(
  'designs and replays a catalog search using %s',
  async mime => {
    const probe = { ...search, fieldName: 'Find books' }
    html =
      '<header><input role="searchbox" aria-label="Find books"></header><main></main><script>' +
      'const box=document.querySelector("input");box.onkeydown=async e=>{if(e.key!=="Enter")return;' +
      'const result=await fetch("/catalog/search",{method:"POST",headers:{"content-type":"' +
      mime +
      '"},body:' +
      (mime === 'application/json' ? 'JSON.stringify({query:box.value})' : 'new URLSearchParams({q:box.value})') +
      '}).then(r=>r.json());document.querySelector("main").innerHTML="<article><h2>"+result.title+"</h2></article>"}</script>'
    if (mime === 'application/x-www-form-urlencoded')
      html = html
        .replace('<input', '<form><input name="q"')
        .replace('</header>', '</form></header>')
        .replace(
          'box.onkeydown=async e=>{if(e.key!=="Enter")return;',
          'box.form.onsubmit=async e=>{e.preventDefault();',
        )
    hits.length = 0
    const design = await verify(probe)
    expect(design.status, design.reason).toBe('VERIFIED')
    await replay(probe, design.bindings)
    expect(hits.filter(h => h === 'POST /catalog/search')).toHaveLength(2)
  },
  25000,
)

it('collects actual labels during exploration and turns a specific requirement into a click', async () => {
  html = tab
  const { page, close } = await startJourneyObserver()
  try {
    const evidence = await inspectAnalysisPage(page, { ...scope, allowSearch: false }, '/', [], 'analysis', {
      extended: true,
      collectExamples: true,
    })
    const planned = automaticChecks(
      {
        environmentId: 'env',
        origin: scope.origin,
        recheck: true,
        pages: [{ path: '/', observed: true, controls: evidence!.controls }],
      },
      ['/'],
      [{ id: 'env', origin: scope.origin }],
      [{ id: 'r', label: 'Change the tab' }],
      {
        requirements: [{ requirementId: 'r', statement: 'Change the tab' }],
        obligations: [
          {
            requirementId: 'r',
            statement: 'Click “Latest” in the main area.',
            acceptanceSignals: ['“New catalog” appears.'],
          },
        ],
      },
    )
    expect(planned?.probes[0]).toMatchObject({ fieldName: 'Latest', kind: 'activate' })
  } finally {
    await close()
  }
})
it('distinguishes reading and filtering from changing data', async () => {
  const { needsInteractionPermission } = await import('./journey-observer-document')
  for (const label of [
    'Search by book',
    'Sort by rate',
    'View comment',
    'Clear all filters',
    'Order by title',
    'View post',
  ])
    expect(needsInteractionPermission(label), label).toBe(false)
  for (const label of [
    'Create draft',
    'Edit post',
    'Delete entry',
    'Send',
    'Vote',
    'Post comment',
    'Book now',
    'Clear all',
  ])
    expect(needsInteractionPermission(label), label).toBe(true)
})
it('holds a change, an order and a deletion for the run instead of sending them', async () => {
  hits.length = 0
  html = tab.replace('document.querySelector', "fetch('/write',{method:'POST'});document.querySelector")
  expect(await verify(activate)).toMatchObject({
    reason: 'ASKS_DURING_RUN',
    effect: { method: 'POST', path: '/write' },
    bindings: { permission: 'ask' },
  })
  html = html.replace('Latest', 'Delete entry')
  expect(await verify({ ...activate, fieldName: 'Delete entry' })).toMatchObject({ reason: 'ASKS_DURING_RUN' })
  html = html.replace('Delete entry', 'Latest').replace('/write', '/api/orders')
  expect(await verify(activate)).toMatchObject({
    reason: 'ASKS_DURING_RUN',
    effect: { method: 'POST', path: '/api/orders' },
  })
  expect(hits.every(h => h === 'GET /')).toBe(true)
}, 15000)
it('refuses stale destinations and pre-existing outcomes', async () => {
  html = tab.replace('<output></output>', '<output>New catalog</output>')
  expect(await verify(activate)).toMatchObject({ reason: 'TRANSITION_UNCONFIRMED' })
  html = '<main><a href="/catalog">Latest</a></main>'
  const link = { ...activate, targetRole: 'link' as const }
  const check = await verify(link)
  html = html.replace('/catalog', '/admin')
  hits.length = 0
  await expect(replay(link, check.bindings)).rejects.toThrow()
  expect(hits).toEqual(['GET /'])
}, 15000)

it('excludes sensitive link names and examples on a public page', async () => {
  html =
    '<main><button>Welcome <span data-private>Person Zero</span></button><article><h2>Photo of <span data-sensitive>Person Four</span></h2></article><label data-private for="nickname">Person Five</label><input type="text" id="nickname"><a href="/patients/42">Person One</a><a href="/%65mployees/joe">Person Two</a><a href="/contacts/olivia">Person Three</a><a href="/browse">Browse</a></main>'
  const { page, close } = await startJourneyObserver()
  try {
    const evidence = await inspectAnalysisPage(page, { ...scope, allowSearch: false }, '/', [], 'analysis', {
      extended: true,
      collectExamples: true,
    })
    expect(JSON.stringify(evidence)).toContain('Browse')
    expect(JSON.stringify(evidence)).not.toContain('Person')
  } finally {
    await close()
  }
})
it.each([
  { ...activate, route: '/billing' },
  { ...filter, query: '12345' },
])('settles a policy refusal before reserving actions', async probe => {
  const { page, close } = await startJourneyObserver()
  try {
    let actions = 0
    const [result] = await observeJourney(page, { ...scope, routes: ['/', '/billing'] }, [probe], {
      before() {
        actions++
      },
      after() {},
      observe() {},
      check() {},
    })
    expect(actions).toBe(0)
    expect(result.status).not.toBe('VERIFIED')
  } finally {
    await close()
  }
})

it.each(['Date of birth', 'Passport number'])('requires approval before typing in %s', async fieldName => {
  html = type.replace('Filter products', fieldName)
  expect(await verify({ ...filter, fieldName })).toMatchObject({
    status: 'PERMISSION',
    reason: 'ACTION_PERMISSION_REQUIRED',
  })
})

it.each([
  ['different', 'opaque'],
  ['ignored', 'other'],
])('rejects a changed suggestion retry (%s, %s)', async (body, action) => {
  hits.length = 0
  html = retrySuggestion(body, action)
  expect(await verify(search)).toMatchObject({ status: 'UNRESOLVED', reason: 'UNAPPROVED_REQUEST' })
  expect(hits.every(h => h.startsWith('GET '))).toBe(true)
})

it.each([
  'Structured',
  'StructuredOrphan',
  'StructuredWrong',
  'StructuredNonEmpty',
  'StructuredPost',
  'StructuredCount',
  'StructuredHidden',
])(
  'checks the result list, count, visible message and suggestion links for %s',
  async query => {
    const probe = { ...search, kind: 'empty' as const, query, expected: 'No posts found' }
    const extra =
      query === 'StructuredPost'
        ? '<a href="/posts/story">Story</a>'
        : query === 'StructuredHidden'
          ? '<article hidden>Hidden</article>'
          : ''
    html = clientSearch.replace(
      "<article><h2>'+text+'</h2></article>",
      '<span>' +
        (query === 'StructuredCount' ? 1 : 0) +
        ' matches</span><div><h2>No posts found</h2><p>Suggested searches</p><div><a href="/search/Fruit">Fruit</a></div>' +
        extra +
        '</div>',
    )
    const result = await verify(probe)
    if (query === 'Structured') {
      expect(result.status, result.reason).toBe('VERIFIED')
      await replay(probe, result.bindings)
      const mismatch = await verify({ ...search, query })
      expect(mismatch.reason).toBe('SIGNAL_NOT_FOUND')
      expect(mismatch.signal).toContain('0 matches')
    } else expect(result.status).not.toBe('VERIFIED')
  },
  20000,
)
it('requires separate GET evidence after a failed suggestion and reports a changed message', async () => {
  const probe = { ...search, kind: 'empty' as const, query: 'Missing', expected: 'No posts found' }
  html = retrySuggestion().replace("<article><h2>'+text+'</h2></article>", "<section><h2>'+text+'</h2></section>")
  html = html.replace("'+text+'", "'+JSON.parse(text.slice(2))[3].children+'")
  const result = await verify(probe)
  expect(result.status, result.reason).toBe('VERIFIED')
  await replay(probe, result.bindings)
  const changed = { ...probe, expected: 'No results found', requirementIds: ['search'] }
  const changedResult = await verify(changed)
  const { canTestOutcome } = await import('./journey-design-knowledge')
  expect(canTestOutcome(changed, changedResult)).toBe(true)
  expect(changedResult).toMatchObject({
    status: 'UNRESOLVED',
    reason: 'OPAQUE_REQUEST_BLOCKED',
    signal: expect.stringContaining('Saw “No posts found”'),
  })
  const original = html
  html = html
    .replace('input.oninput=', 'window.noSuggestion=')
    .replace(" await fetch(path,{method:'POST'", " if(false) await fetch(path,{method:'POST'")
  expect(await verify({ ...probe, expected: 'No results found' })).toMatchObject({
    status: 'MISMATCH',
    reason: 'EMPTY_MESSAGE_CHANGED',
  })
  html = original
    .replace("'+JSON.parse(text.slice(2))[3].children+'", 'No posts found')
    .replace(" await fetch(path,{method:'POST'", " if(false) await fetch(path,{method:'POST'")
  expect(await verify({ ...probe, query: 'Other' })).toMatchObject({
    status: 'UNRESOLVED',
    reason: 'OPAQUE_REQUEST_BLOCKED',
  })
  html = html
    .replace("'/search/'+encodeURIComponent(input.value)", "'/?tab=all'")
    .replace("path+'?_rsc=abc'", "path+'&_rsc=abc'")
  expect(await verify(probe)).toMatchObject({ reason: 'OPAQUE_REQUEST_BLOCKED' })
}, 25000)

it('recognizes an identical retry if the first suggestion starts during the results read', async () => {
  html = retrySuggestion()
    .replace('input.oninput=', 'window.delayed=')
    .replace(
      " await fetch(path,{method:'POST'",
      " await fetch('/',{method:'POST',headers:{'next-action':'opaque'},body:'ignored'}).catch(()=>{});await fetch(path,{method:'POST'",
    )
  hits.length = 0
  expect(await verify(search)).toMatchObject({ status: 'VERIFIED' })
  expect(hits.every(hit => hit.startsWith('GET '))).toBe(true)
})
