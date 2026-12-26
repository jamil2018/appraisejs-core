import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileReviewedPortablePlaywright, exportReviewedJourney } from '@/lib/runtime-capsule/journey-export-plan'
import { reviewedSupplementalLocators } from '@/lib/runtime-capsule/journey-source'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { expectedTextSelector } from '../../../packages/cucumber-runtime/src/verified-run'
import { designMapping, designPlan, repeatSearch } from './journey-design-gates'
import { observeJourney, type ObserverProbe } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'

const hash = 'sha256:' + '3'.repeat(64)
const order = 'Order confirmed. Order number 1042'
const posts = ['Apricot Jam', 'Plum Cake']

/** One small shop. Each defect leaves the page usable but makes exactly one approved result wrong. */
type Defect = 'order' | 'search' | 'detail' | 'empty' | 'blank' | 'filter' | 'header'
const pages: Record<string, (defect?: Defect) => string> = {
  '/posts/apricot': defect => `<main><h1>${defect === 'detail' ? 'Not found' : posts[0]}</h1></main>`,
  '/shop': defect => `<main><h1>Cart</h1><button type="button">Place order</button><output></output></main><script>
      // Attach late, as a hydrating page does. An early click would be lost.
      setTimeout(() => document.querySelector('button').onclick = () => setTimeout(() => {
        document.querySelector('output').textContent = '${defect === 'order' ? 'Order failed' : order}'
      }, 200), 250)</script>`,
  '/filter': defect => `<main><input type="text" aria-label="Filter products" ${defect === 'filter' ? 'disabled' : ''}>
      <output></output></main><script>document.querySelector('input').oninput = event => {
        document.querySelector('output').textContent = event.target.value === 'Cedar' ? 'One product' : ''
      }</script>`,
}
const explore = (
  defect?: Defect,
) => `<header>${defect === 'header' ? '' : '<input type="search" aria-label="Search posts">'}</header>
    <main><h1>Explore</h1><form action="/explore"><input type="search" aria-label="Find a post" name="q">
      <button>Search</button></form><section></section></main><script>
      const cards = ${JSON.stringify(posts)}
      const section = document.querySelector('section')
      const show = names => { section.innerHTML = names.map(name =>
        '<article><h2>' + (name === 'Apricot Jam' ? '<a href="/posts/apricot">' + name + '</a>' : name) + '</h2></article>').join('') }
      if (location.search !== '?list') document.forms[0].dataset.fresh = 'yes'
      else show(cards)
      document.forms[0].onsubmit = event => {
        event.preventDefault()
        const query = event.target.q.value.trim()
        const found = cards.filter(name => name.startsWith(query))
        if (${defect === 'search'}) return
        setTimeout(() => {
          if (!query) section.innerHTML = '<h2>${defect === 'blank' ? 'Error' : 'All posts'}</h2>'
          else if (!found.length) section.innerHTML = '<h2>No posts found</h2>' + ${defect === 'empty' ? "'<ul><li>Plum Cake</li></ul>'" : "''"}
          else show(found)
        }, 150)
      }</script>`

const field = { route: '/explore', region: 'main' as const, fieldName: 'Find a post' }
const probes = {
  order: {
    id: 'order',
    kind: 'activate',
    route: '/shop',
    region: 'main',
    targetRole: 'button',
    fieldName: 'Place order',
    expected: order,
  },
  filter: {
    id: 'filter',
    kind: 'type',
    route: '/filter',
    region: 'main',
    targetRole: 'textbox',
    fieldName: 'Filter products',
    query: 'Cedar',
    expected: 'One product',
  },
  header: { id: 'header', kind: 'fill', route: '/explore', region: 'header', fieldName: 'Search posts', query: 'Plum' },
  search: { ...field, id: 'search', kind: 'search', query: 'Plum', expected: 'Plum Cake' },
  detail: {
    ...field,
    id: 'detail',
    kind: 'detail',
    query: 'Apricot',
    expected: posts[0],
    detailRoute: '/posts/apricot',
  },
  empty: { ...field, id: 'empty', kind: 'empty', query: 'Kumquat', expected: 'No posts found' },
  blank: { ...field, id: 'blank', kind: 'blank', expected: 'All posts' },
} satisfies Record<Defect, ObserverProbe>

type Bindings = Awaited<ReturnType<typeof observeJourney>>[number]['bindings']
function plan(origin: string, probe: ObserverProbe, bindings: Bindings) {
  return {
    discoveryObservationId: 'observed',
    ...designPlan(origin, {
      id: 'v',
      claimRevisionId: 'c',
      observationId: 'o',
      evidenceHash: hash,
      probe: { ...probe, requirementIds: ['r'] },
      bindings,
    }),
  }
}

/** The same mapping, step definitions and invocations that Test preparation stores for an approved scenario. */
function prepared(design: Parameters<typeof designMapping>[0]) {
  const { steps } = designMapping(design, {
    scenarioRevisionId: 'revision',
    behavioralIntent: { steps: design.steps.map((step, index) => ({ ...step, stepId: 'step-' + index })) },
  } as unknown as Parameters<typeof designMapping>[1])
  const definitions = steps.map(step => {
    const definition = builtInStepDefinitions.find(row => row.identity.id === step.stepDefinition.id)!
    return {
      definition,
      step: { id: definition.identity.id, version: '1', definitionHash: computeStepReferenceHash(definition) },
    }
  })
  const locatorRequirements = steps.flatMap(step => step.locatorRequirements)
  const manifest = {
    kind: 'PREPARED_RUNTIME_CAPSULE',
    sourceScenarioRevisionId: 'revision',
    sourceScenarioContentHash: hash,
    locatorRequirements,
    steps: steps.map(step => ({ ...step, stepId: step.sourceScenarioStepId, definition: step.stepDefinition })),
  }
  const manifestJson = JSON.stringify(manifest)
  return {
    identity: {
      manifestJson,
      testCaseId: 'case',
      scenarioRevisionId: 'revision',
      scenarioContentHash: hash,
    },
    selection: [
      {
        suite: { id: 'suite', name: 'Suite' },
        testCase: {
          id: 'case',
          title: design.intent.title,
          description: '',
          steps: steps.map((step, order) => ({
            id: 'qjstep_' + order,
            order,
            label: '',
            gherkinStep: 'Given a step',
            invocation: {
              step: step.stepDefinition,
              inputs: Object.fromEntries([
                ...step.parameters.map(input => [input.name, input.value]),
                ...step.locatorRequirements.map(input => [input.parameterName, input.requirementId]),
              ]),
            },
          })),
        },
      },
    ],
    definitions,
    locators: reviewedSupplementalLocators({
      manifestJson,
      scenarioRevisionId: 'revision',
      preparedCapsuleId: 'capsule',
      targetProjectId: 'p',
    }),
  }
}

type Report = {
  status: string
  reason?: string
  steps: Array<{ stepId: string; status: string; expected?: string; observed?: string }>
}
const parity = process.env.APPRAISE_NATIVE_PARITY === '1'

describe.concurrent('exported Journey tests', { timeout: 60_000 }, () => {
  const sites: Array<{ origin: string; close: () => void }> = []
  let directory: string
  let origin: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-journey-export-'))
    origin = await site()
  })
  afterAll(async () => {
    for (const { close } of sites) close()
    await rm(directory, { recursive: true, force: true })
  })
  async function site(defect?: Defect) {
    const server = createServer((request, response) =>
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end('<!doctype html><title>Shop</title>' + (pages[request.url!] ?? explore)(defect)),
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    sites.push({ origin: address, close: () => server.close() })
    return address
  }
  async function observed(probe: ObserverProbe) {
    const { page, close } = await startJourneyObserver()
    try {
      const scope = {
        origin,
        environmentId: 'env',
        journeyId: 'j',
        targetProjectId: 'p',
        scopeHash: 's',
        routes: ['/shop', '/filter', '/explore', '/posts/apricot'],
        allowSearch: true,
        loadResources: true as const,
      }
      const hooks = { before() {}, after() {}, observe() {}, check() {} }
      const [check] = await observeJourney(page, scope, [probe], hooks)
      expect(check.status, check.reason).toBe('VERIFIED')
      return check.bindings
    } finally {
      await close()
    }
  }
  async function run(source: string, base?: string, allowChanges?: string) {
    const file = path.join(directory, crypto.randomUUID() + '.cjs')
    // These local pages answer within half a second. A shorter limit keeps the expected failures quick.
    await writeFile(file, source.replace('const timeoutMs = 15000', 'const timeoutMs = 5000'))
    // Chromium runs as a separate process with only the exported file and the browser library.
    const modules = [path.resolve('node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter)
    const env = {
      ...process.env,
      NODE_PATH: modules,
      ...(base && { APPRAISE_BASE_URL: base }),
      APPRAISE_ALLOW_CHANGES: allowChanges,
    }
    return new Promise<Report>((resolve, reject) =>
      execFile(process.execPath, [file], { env }, (error, stdout) => {
        if (!stdout) return reject(error)
        const report: Report = JSON.parse(stdout)
        expect(error ? error.code : 0).toBe(
          ['PASSED', 'SKIPPED'].includes(report.status) ? 0 : report.status === 'FAILED' ? 1 : 2,
        )
        resolve(report)
      }),
    )
  }

  it.each(Object.keys(probes) as Defect[])('passes on the approved site and catches a broken %s', async name => {
    const source = prepared(plan(origin, probes[name], await observed(probes[name])))
    const portable = compileReviewedPortablePlaywright(source)
    expect(portable.source).not.toContain(origin)
    const [passed, failed] = await Promise.all([run(portable.source, origin), run(portable.source, await site(name))])
    expect(passed, JSON.stringify(passed)).toMatchObject({ status: 'PASSED' })
    expect(passed.steps.every(step => step.status === 'PASSED')).toBe(true)
    expect(failed.status, JSON.stringify(failed)).not.toBe('PASSED')
    if (!parity) return
    const [selenium, broken] = await Promise.all(
      [origin, await site(name)].map(baseUrl =>
        run(exportReviewedJourney({ ...source, baseUrl, target: 'selenium' }).source),
      ),
    )
    expect(selenium, JSON.stringify(selenium)).toMatchObject({ status: 'PASSED' })
    expect(broken.status, JSON.stringify(broken)).not.toBe('PASSED')
  })

  it('keeps a second search in the first result page and reports what was missing', async () => {
    const [empty, search] = await Promise.all([observed(probes.empty), observed(probes.search)])
    const result = expectedTextSelector('Plum Cake')
    const design = repeatSearch(
      plan(origin, probes.empty, empty),
      plan(origin, probes.search, { ...search, result }),
      0,
    )
    const { source } = compileReviewedPortablePlaywright(prepared(design))
    expect(await run(source, origin)).toMatchObject({ status: 'PASSED' })
    const failed = await run(source, await site('search'))
    expect(failed.steps.find(step => step.status === 'FAILED')).toMatchObject({
      expected: 'The approved element is visible',
      observed: 'The element did not match the approved expectation.',
    })
  })

  it('skips a test that changes data until the person running it allows changes', async () => {
    const reviewed = prepared(plan(origin, probes.order, await observed(probes.order)))
    const { source } = compileReviewedPortablePlaywright({ ...reviewed, changesData: true })
    expect(await run(source, origin)).toMatchObject({
      status: 'SKIPPED',
      reason: expect.stringContaining('APPRAISE_ALLOW_CHANGES=true'),
    })
    expect(await run(source, origin, 'true')).toMatchObject({ status: 'PASSED' })
  })

  // Both posts are listed before the search, so their text alone proves nothing.
  it('fails when a search leaves the original list unchanged', async () => {
    const listed = { ...probes.search, route: '/explore' as const }
    const bindings = { ...(await observed(listed)), result: expectedTextSelector('Plum Cake') }
    const { source } = compileReviewedPortablePlaywright(prepared(plan(origin, listed, bindings)))
    const onList = source.replace('new URL("/explore", baseUrl)', 'new URL("/explore?list", baseUrl)')
    expect(onList).not.toBe(source)
    expect(await run(onList, origin)).toMatchObject({ status: 'PASSED' })
    const failed = await run(onList, await site('search'))
    expect(failed.steps.at(-1)).toMatchObject({ status: 'FAILED', expected: 'Plum Cake' })
  })
})
