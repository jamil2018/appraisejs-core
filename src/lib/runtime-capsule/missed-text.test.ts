import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { expectedTextSelector } from '../../../packages/cucumber-runtime/src/verified-run'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { designMapping, designPlan } from '@/services/coordinator/journey-design-gates'
import { observeJourney } from '@/services/coordinator/journey-observer'
import { startJourneyObserver } from '@/services/coordinator/journey-observer-runtime'
import { generateExecutableBindings } from './binding-generator'
import { generateSupportFiles } from './file-generator'

const generic = 'The approved browser operation failed.'
const missing = 'The exact text "Total: $45" was not on the page.'

it.concurrent.each([
  ['the closest text', '<p>Total: $40</p>', `${missing} The closest text was "Total: $40".`],
  ['nothing when two texts are equally close', '<p>Total: $40</p><p>Total: $41</p>', missing],
  ['nothing when no text is close', '<p>Sorry, try again</p>', missing],
  ['nothing private', '<p data-private>Total: $40</p>', missing],
  ['nothing when the text is there twice', '<p>Total: $45</p><p>Total: $45</p>', generic],
])(
  'a failed result check reports the missing text and %s',
  async (_name, result, message) => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end(`<main><h1>Shop</h1><button type="button">Show price</button><section></section></main><script>
        document.querySelector('button').onclick = () => { document.querySelector('section').innerHTML = ${JSON.stringify(result)} }</script>`)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-missed-'))
    try {
      const probe = {
        id: 'price',
        kind: 'activate' as const,
        route: '/',
        region: 'main' as const,
        targetRole: 'button' as const,
        fieldName: 'Show price',
        expected: 'Total: $45',
      }
      const observer = await startJourneyObserver()
      const [check] = await observeJourney(
        observer.page,
        {
          origin,
          allowSearch: true,
          loadResources: true,
          routes: ['/'],
          environmentId: 'environment',
          journeyId: 'journey',
          targetProjectId: 'project',
          scopeHash: hashCanonical('scope'),
        },
        [probe],
        { before: () => {}, after: () => {}, observe: () => {}, check: () => {} },
      ).finally(observer.close)
      const bindings = { ...check.bindings, result: expectedTextSelector(probe.expected) }
      const plan = {
        discoveryObservationId: 'discovery',
        ...designPlan(origin, {
          probe: { ...probe, requirementIds: ['price'] },
          id: 'verified',
          observationId: check.afterId!,
          claimRevisionId: 'claim',
          evidenceHash: hashCanonical(check),
          bindings,
        }),
      }
      const mapping = designMapping(plan, {
        scenarioRevisionId: 'review',
        behavioralIntent: {
          ...plan.intent,
          steps: plan.intent.steps.map((step, i) => ({ ...step, stepId: 'step' + i })),
        },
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
        bindings: [{ caseId: 'price', steps }],
      })
      const support = generateSupportFiles(runtime('index.js'), runtime('hooks.js'), true, {
        ...probe,
        origin,
        caseId: 'price',
        loadResources: true,
        bindings,
        operations: plan.operations.flat(),
      })
      await fs.writeFile(path.join(root, 'actions.mjs'), actions)
      await fs.writeFile(path.join(root, 'hooks.mjs'), support[1].bytes)
      await fs.writeFile(
        path.join(root, 'test.feature'),
        'Feature: Price\n  @ts_suite @tc_price\n  Scenario: Price\n' +
          steps.map(step => '    ' + step.keywordText).join('\n') +
          '\n',
      )
      const output = await new Promise<string>((resolve, reject) =>
        execFile(
          process.execPath,
          [
            path.resolve('node_modules/@cucumber/cucumber/bin/cucumber.js'),
            'test.feature',
            ...['--import', 'actions.mjs', '--import', 'hooks.mjs'],
          ],
          { cwd: root, env: { ...process.env, APPRAISE_BASE_URL: origin, BROWSER: 'chromium', HEADLESS: 'true' } },
          (error, stdout, stderr) => (error ? resolve(stdout + stderr) : reject(new Error('The run passed.'))),
        ),
      )
      expect(output).toContain('Error: ' + message)
      if (!message.includes('closest')) expect(output).not.toContain('The closest text')
    } finally {
      server.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  },
  90_000,
)
