import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { verifiedLinkFact } from './app-managed-verified-link-evidence'
import { expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { designPin, designPlan } from './journey-design-gates'
import type { TriageInput } from './quality-journey-triage-input'
import { withVerifiedLinkCases } from './verified-link-cases'

function fixture(route = '/', origin = 'http://127.0.0.1:1111') {
  const plan = {
    discoveryObservationId: 'obs',
    ...designPlan(origin, {
      probe: {
        kind: 'inspect',
        id: 'inspect_root_link',
        region: 'main',
        route,
        expected: 'About',
        targetRole: 'link',
        requirementIds: ['requirement'],
      },
      id: 'verification',
      claimRevisionId: 'claim',
      observationId: 'observed',
      evidenceHash: hash('evidence'),
      bindings: { result: 'html:nth-of-type(1) > body:nth-of-type(1) > main:nth-of-type(1) > a:nth-of-type(1)' },
    }),
  }
  plan.intent.steps[1]!.action = 'Find the “About” link in the main area'
  const behavioralIntent = { ...plan.intent, steps: plan.intent.steps.map((s, i) => ({ ...s, stepId: 'step' + i })) }
  const revision = { scenarioRevisionId: 'rev1', behavioralIntent }
  const enrichment = {
    observationIds: ['obs'],
    resourceAssumptionIds: plan.resources,
    feasibilityNotes: [designPin(plan, revision)],
  }
  const layout = { x: 0, y: 0, sequence: 0 }
  const exact = { ...revision, stableScenarioId: 'scenario', layout, enrichment }
  const contentHash = hash(exact)
  const row = {
    ...exact,
    contentHash,
    behavioralIntentJson: JSON.stringify(behavioralIntent),
    behavioralIntentHash: hash(behavioralIntent),
    layoutJson: JSON.stringify(layout),
    layoutHash: hash(layout),
    enrichmentJson: JSON.stringify(enrichment),
    enrichmentHash: hash(enrichment),
  }
  const capsules = [
    {
      scenarioContentHash: contentHash,
      scenarioRevisionId: 'rev1',
      testCaseId: 'case1',
      preparedCapsuleId: 'prepared',
    },
  ]
  const cycle = { preparedCapsulesHash: hash(capsules), preparedCapsulesJson: JSON.stringify(capsules) }
  const client = {
    qualityJourneyExecutionCycle: { findFirst: async () => cycle },
    qualityJourneyScenarioRevision: { findMany: async () => [row] },
  } as unknown as Prisma.TransactionClient
  const input: TriageInput = {
    journeyId: 'journey',
    targetProjectId: 'project',
    executionCycleId: 'execution',
    cycleId: 'cycle',
    analysis: {
      artifactId: 'analysis',
      revisionId: 'analysis1',
      contentHash: hash('analysis'),
      content: { requirements: [] },
    },
    scenarios: [
      {
        artifactId: 'scenario',
        revisionId: 'rev1',
        contentHash,
        intent: behavioralIntent,
        assertionSteps: [[1], [3, 4]],
      },
    ],
    runs: [
      {
        scenarioRevisionId: 'rev1',
        testRunId: 'run',
        runId: 'runtime',
        evidenceReceiptId: 'receipt',
        receiptHash: hash('receipt'),
        evidence: {
          preparedCapsulesHash: cycle.preparedCapsulesHash,
          preparedCapsuleId: 'prepared',
          status: 'COMPLETED',
          result: 'PASSED',
          missingArtifacts: [],
          evidenceHealth: 'valid',
        },
      },
    ],
  }
  return { input, client, cycle, row, plan }
}

it('recovers the single-case identity without changing historical assignment bytes', async () => {
  const { input, client } = fixture()
  const before = JSON.stringify(input)
  const result = await withVerifiedLinkCases(input, client)
  expect(result.runs[0].verifiedLinkCaseId).toBe('case1')
  expect(JSON.stringify(input)).toBe(before)
})

it('withholds the case for another route, changed pin, stale capsule, or wrong grouped identity', async () => {
  for (const variant of ['route', 'pin', 'capsule', 'case', 'scope']) {
    const { input, client, cycle, row } = fixture(variant === 'route' ? '/other' : '/')
    if (variant === 'pin') row.enrichmentJson = '{}'
    if (variant === 'capsule') cycle.preparedCapsulesJson = '[]'
    if (variant === 'case') input.runs[0].testCaseId = 'other'
    if (variant === 'scope') input.runs[0].evidence.preparedCapsulesHash = hash('other')
    expect((await withVerifiedLinkCases(input, client)).runs[0].verifiedLinkCaseId, variant).toBeUndefined()
  }
})

it('carries a real Chromium observation through Cucumber JSON into only the matching approved case', async () => {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<!doctype html><html><body><main><a href="/about">About</a></main></body></html>')
  })
  const root = process.cwd()
  const dir = await mkdtemp(join(root, '.link-run-'))
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const { input, client, plan } = fixture('/', origin)
    const policy = {
      origin,
      route: '/',
      caseId: 'case1',
      linkScenarioRevisionId: 'rev1',
      kind: 'inspect',
      region: 'main',
      targetRole: 'link',
      expected: 'About',
      bindings: plan.check.bindings,
      operations: plan.operations.flat(),
    }
    await writeFile(
      join(dir, 'test.feature'),
      'Feature: Verified evidence\n  @tc_case1\n  Scenario: Check\n    Given navigation\n    Then route\n    Then wait\n    Then visible\n    Then text\n',
    )
    await writeFile(
      join(dir, 'steps.mjs'),
      `
import { Given, Then } from '@cucumber/cucumber'
import '../packages/cucumber-runtime/src/world.ts'
import { installVerifiedRun } from '../packages/cucumber-runtime/src/hooks.ts'
import assert from 'node:assert/strict'
const policy = ${JSON.stringify(policy)}
installVerifiedRun(policy)
const selector = ${JSON.stringify(plan.steps[1]!.actions[2]!.css)}
Given('navigation', async function(){await this.page.goto(policy.origin + '/')})
Then('route', function(){assert.equal(this.page.url(), policy.origin + '/')})
Then('wait', async function(){await this.page.locator(selector).waitFor({state:'visible',timeout:3000})})
Then('visible', async function(){assert.ok(await this.page.locator(selector).isVisible())})
Then('text', async function(){assert.equal(await this.page.locator(selector).textContent(),policy.expected)})
`,
    )
    await promisify(execFile)(
      process.execPath,
      [
        '--import',
        'tsx',
        '../node_modules/@cucumber/cucumber/bin/cucumber.js',
        'test.feature',
        '--import',
        './steps.mjs',
        '--format',
        'json:result.json',
      ],
      {
        cwd: dir,
        timeout: 20000,
        env: {
          NODE_ENV: 'test',
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
          HEADLESS: 'true',
          APPRAISE_BASE_URL: origin,
        },
      },
    )
    const text = await readFile(join(dir, 'result.json'), 'utf8')
    const descriptor = {
      kind: 'report',
      contentHash: 'sha256:' + createHash('sha256').update(text).digest('hex'),
      size: Buffer.byteLength(text),
    }
    input.runs[0].evidence.artifacts = [descriptor]
    const projected = await withVerifiedLinkCases(input, client)
    const evidence = [{ ...descriptor, text, receiptId: 'receipt', artifactKind: 'report' }]
    expect(verifiedLinkFact(projected, evidence, projected.runs[0])).toMatchObject({ reportStepIndex: 4 })
    expect(verifiedLinkFact(input, evidence, input.runs[0])).toBeUndefined()
    expect(text).not.toContain(policy.bindings.result)
    expect(text).not.toContain('About')
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
