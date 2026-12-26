import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { expectedTextSelector } from '../../../packages/cucumber-runtime/src/verified-run'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { readRunPermission } from '@/lib/test-run/run-progress'
import { designMapping, designPlan } from '@/services/coordinator/journey-design-gates'
import { observeJourney } from '@/services/coordinator/journey-observer'
import { startJourneyObserver } from '@/services/coordinator/journey-observer-runtime'
import { generateExecutableBindings } from './binding-generator'
import { generateSupportFiles } from './file-generator'

const changes: string[] = []
const requests: string[] = []
/** The shop keeps the cart per visitor, so the page shows the item only if the visitor's cookie survives. */
const server = createServer(async (request, response) => {
  requests.push(request.method + ' ' + request.url)
  let body = ''
  for await (const chunk of request) body += chunk
  if (request.method === 'POST') {
    changes.push(request.url + ' ' + body)
    return response
      .writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'visitor=7; Path=/; HttpOnly' })
      .end('{"ok":true}')
  }
  response.writeHead(200, { 'content-type': 'text/html' })
  if (request.url === '/cart')
    return response.end(
      request.headers.cookie?.includes('visitor=7')
        ? '<main><h1>Apricot Jam is in your cart</h1><p>1 item</p></main>'
        : '<main>Empty</main>',
    )
  response.end(`<main><h1>Apricot Jam</h1><button type="button">Add to cart</button></main><script>
    document.querySelector('button').onclick = () => fetch('/api/items', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: 'apricot', quantity: 1 }) })
      .then(response => { if (response.ok) location.href = '/cart' })</script>`)
})
let origin: string
let root: string
let designed: string[]

beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-permission-'))
  const probe = {
    id: 'add',
    kind: 'activate' as const,
    route: '/jam',
    region: 'main' as const,
    targetRole: 'button' as const,
    fieldName: 'Add to cart',
    expected: 'Apricot Jam is in your cart',
  }
  const observer = await startJourneyObserver()
  const [check] = await observeJourney(
    observer.page,
    {
      origin,
      allowSearch: true,
      loadResources: true,
      routes: ['/jam'],
      environmentId: 'environment',
      journeyId: 'journey',
      targetProjectId: 'project',
      scopeHash: hashCanonical('scope'),
    },
    [probe],
    { before: () => {}, after: () => {}, observe: () => {}, check: () => {} },
  ).finally(observer.close)
  expect(check).toMatchObject({ reason: 'ASKS_DURING_RUN', effect: { method: 'POST', path: '/api/items' } })
  designed = [...requests]
  // The result was not seen during design, so the test looks for the approved text.
  const bindings = { ...check.bindings, result: expectedTextSelector(probe.expected) }
  const plan = {
    discoveryObservationId: 'discovery',
    ...designPlan(origin, {
      probe: { ...probe, requirementIds: ['cart'] },
      id: 'verified',
      observationId: check.afterId!,
      claimRevisionId: 'claim',
      evidenceHash: hashCanonical(check),
      bindings,
    }),
  }
  const mapping = designMapping(plan, {
    scenarioRevisionId: 'review',
    behavioralIntent: { ...plan.intent, steps: plan.intent.steps.map((step, i) => ({ ...step, stepId: 'step' + i })) },
  })
  const steps = mapping.steps.map((row, index) => ({
    keywordText: 'When step ' + index,
    invocation: {
      step: row.stepDefinition,
      inputs: Object.fromEntries([
        ...row.parameters.map(item => [item.name, item.value]),
        ...row.locatorRequirements.map(item => [item.parameterName, item.requirementId]),
      ]),
    },
  }))
  const runtime = (file: string) => pathToFileURL(path.resolve('packages/cucumber-runtime/dist', file)).href
  const actions = generateExecutableBindings({
    grouped: false,
    guarded: true,
    runtimeImport: runtime('index.js'),
    sealedDefinitions: mapping.steps.map(row => ({
      step: row.stepDefinition,
      definition: builtInStepDefinitions.find(item => item.identity.id === row.stepDefinition.id)!,
    })),
    extensionModules: {},
    selectors: Object.fromEntries(
      mapping.steps.flatMap(row =>
        row.locatorRequirements.map(item => [item.requirementId, item.reviewedSelector!.selector]),
      ),
    ),
    bindings: [{ caseId: 'add', steps }],
  })
  const support = generateSupportFiles(runtime('index.js'), runtime('hooks.js'), true, {
    ...probe,
    origin,
    caseId: 'add',
    loadResources: true,
    bindings,
    operations: plan.operations.flat(),
  })
  await fs.writeFile(path.join(root, 'actions.mjs'), actions)
  await fs.writeFile(path.join(root, 'hooks.mjs'), support[1].bytes)
  await fs.writeFile(
    path.join(root, 'test.feature'),
    'Feature: Cart\n  @ts_suite @tc_add\n  Scenario: Add\n' +
      steps.map(step => '    ' + step.keywordText).join('\n') +
      '\n',
  )
}, 60_000)
afterAll(async () => {
  server.close()
  await fs.rm(root, { recursive: true, force: true })
})

async function run(answer?: 'ALLOWED' | 'REFUSED') {
  requests.length = changes.length = 0
  const child = spawn(
    process.execPath,
    [
      path.resolve('node_modules/@cucumber/cucumber/bin/cucumber.js'),
      'test.feature',
      ...['--import', 'actions.mjs', '--import', 'hooks.mjs'],
    ],
    {
      cwd: root,
      env: { ...process.env, APPRAISE_BASE_URL: origin, BROWSER: 'chromium', HEADLESS: 'true' },
    },
  )
  let output = ''
  let asked: ReturnType<typeof readRunPermission>
  let sentBeforeAnswer = -1
  if (!answer) child.stdin.end()
  child.stderr.on('data', data => (output += data))
  child.stdout.on('data', data => {
    output += data
    const request = readRunPermission(output.split('\n'))
    if (!answer || !request || asked) return
    asked = request
    sentBeforeAnswer = changes.length
    child.stdin.write(`appraise.permission.v1 ${request.requestId} ${answer}\n`)
  })
  const [code] = await once(child, 'close')
  return { code, output, asked, sentBeforeAnswer }
}

it('designs a change without sending it', () => {
  expect(designed).toEqual(['GET /jam'])
})

it('pauses the run, sends the allowed change once and checks its result as the same visitor', async () => {
  const { code, output, asked, sentBeforeAnswer } = await run('ALLOWED')
  expect(code, output.slice(-3000)).toBe(0)
  expect(asked).toMatchObject({
    caseId: 'add',
    control: 'Add to cart',
    hardToUndo: false,
    method: 'POST',
    url: origin + '/api/items',
    body: '{"product":"apricot","quantity":1}',
  })
  expect(sentBeforeAnswer).toBe(0)
  expect(changes).toEqual(['/api/items {"product":"apricot","quantity":1}'])
}, 60_000)

it.each(['REFUSED', undefined] as const)(
  'sends nothing and explains the stop when the answer is %s',
  async answer => {
    const { code, output } = await run(answer)
    expect(code).not.toBe(0)
    expect(output).toContain('Permission refused. Appraise did not send the change')
    expect(changes).toEqual([])
  },
  60_000,
)
