import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { readReportSeal } from '@/services/test-run/journey-report-seal'
import { readPublishedTriage } from './failure-explanation'
import { readSortedFailures } from './sorted-failures'

vi.mock('./failure-explanation', () => ({ readPublishedTriage: vi.fn() }))
vi.mock('@/services/test-run/journey-report-seal', async original => ({
  ...(await original<typeof import('@/services/test-run/journey-report-seal')>()),
  readReportSeal: vi.fn(),
}))

const targetProjectId = 'shop'
const wrongText = 'OperationExecutionError: Target text did not contain "Welcome".'
const unreachable = 'Failed to navigate to the / url: page.goto: net::ERR_CONNECTION_REFUSED'
let directory: string
let client: PrismaClient
let day = 1

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-sorted-failures-'))
  const database = path.join(directory, 'runs.db')
  await copyMigratedTestDatabase(database)
  client = new PrismaClient({ datasources: { db: { url: `file:${database}` } } })
  await createTargetProjectFixture(client, {
    id: targetProjectId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: directory,
    canonicalPath: directory,
    displayName: 'Shop',
    fingerprint: 'shop',
  })
  for (const id of ['local', 'staging'])
    await client.environment.create({ data: { id, name: id, baseUrl: 'http://127.0.0.1', targetProjectId } })
})

afterAll(async () => {
  await client?.$disconnect()
  if (directory) await rm(directory, { recursive: true, force: true })
})

type Options = { error?: string; selector?: string; otherSelector?: string; environmentId?: string; journey?: boolean }

async function run(testCaseId: string, options: Options = {}) {
  const { error, selector = '#heading', otherSelector = '#other', environmentId = 'local', journey } = options
  const completedAt = new Date(Date.UTC(2026, 0, day++))
  const id = `${testCaseId}-${day}`
  const steps = [
    {
      order: 0,
      gherkinStep: 'Then the heading says Welcome',
      invocation: { step: { id: 'browser.assertions.text' }, inputs: { target: 'heading', text: 'Welcome' } },
    },
  ]
  const otherSteps = [{ ...steps[0], invocation: { step: { id: 'click' }, inputs: { target: 'other' } } }]
  const result = error ? 'FAILED' : 'PASSED'
  await client.testRun.create({
    data: {
      id,
      name: id,
      targetProjectId,
      environmentId,
      startedAt: completedAt,
      completedAt,
      status: 'COMPLETED',
      result,
      evidenceHealth: 'valid',
      intent: journey ? 'QUALITY_JOURNEY' : 'INDEPENDENT',
      runtimeCapsule: {
        create: {
          targetProjectId,
          validationHash: id,
          capsuleHash: id,
          manifestHash: id,
          storagePath: id,
          manifestJson: JSON.stringify({
            source: {
              snapshot: {
                environmentId,
                browserEngine: 'CHROMIUM',
                selection: [{ testCase: { id: testCaseId, steps } }, { testCase: { id: 'other', steps: otherSteps } }],
                locators: [
                  { id: 'heading', value: selector },
                  { id: 'other', value: otherSelector },
                ],
              },
            },
          }),
        },
      },
      testCases: { create: { id: `${id}-link`, testCaseId, status: 'COMPLETED', result } },
      reports: {
        create: {
          id: `${id}-report`,
          name: id,
          targetProjectId,
          features: {
            create: {
              name: 'Shop',
              uri: 'shop.feature',
              line: 1,
              keyword: 'Feature',
              scenarios: {
                create: {
                  id: `${id}-scenario`,
                  name: testCaseId,
                  line: 2,
                  keyword: 'Scenario',
                  type: 'scenario',
                  cucumberId: testCaseId,
                  steps: {
                    create: {
                      id: `${id}-step`,
                      keyword: 'THEN',
                      name: 'the heading says Welcome',
                      status: result,
                      duration: '1',
                      order: 0,
                      errorMessage: error,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  })
  await client.reportTestCase.create({
    data: {
      reportId: `${id}-report`,
      testCaseId,
      testRunTestCaseId: `${id}-link`,
      reportScenarioId: `${id}-scenario`,
      duration: '1',
    },
  })
  const sorted = await readSortedFailures({ targetProjectId, reportId: `${id}-report` }, client)
  return { reportId: `${id}-report`, kind: sorted[0]?.failure.kind }
}

const createCase = (id: string) => client.testCase.create({ data: { id, title: id, description: id, targetProjectId } })

it('compares a failure only with earlier runs of the same unchanged test', async () => {
  await createCase('greeting')
  expect((await run('greeting', { error: wrongText })).kind).toBe('UNCLEAR')
  expect((await run('greeting')).kind).toBeUndefined()
  // Another element, or another environment, makes it a different check.
  expect((await run('greeting', { error: wrongText, selector: 'h1' })).kind).toBe('UNCLEAR')
  expect((await run('greeting', { error: wrongText, environmentId: 'staging' })).kind).toBe('UNCLEAR')
  // An edit to some other test in the run does not.
  expect((await run('greeting', { error: wrongText, otherSelector: '#moved' })).kind).toBe('FLAKY')
})

it('ignores outages in the history and never lets a later run relabel an older failure', async () => {
  await createCase('outage')
  await run('outage', { error: unreachable })
  await run('outage')
  const broke = await run('outage', { error: wrongText })
  expect(broke.kind).toBe('BUG')
  await run('outage')
  expect((await run('outage', { error: wrongText })).kind).toBe('FLAKY')
  const reread = await readSortedFailures({ targetProjectId, reportId: broke.reportId }, client)
  expect(reread[0]?.failure.kind).toBe('BUG')
  expect(await readSortedFailures({ targetProjectId: 'elsewhere', reportId: broke.reportId }, client)).toEqual([])
})

it('accepts only a settled Journey finding', async () => {
  await createCase('journey')
  const finding = { kind: 'TARGET_DEFECT', confidence: 'HIGH', unresolved: false }
  const seal = (testCaseId: string) =>
    vi.mocked(readReportSeal).mockReturnValue({
      cycle: { id: 'cycle', journeyId: 'journey' },
      scenarios: [{ testCaseId, scenarioRevisionId: 'revision', preparedCapsuleId: 'prepared', result: 'FAILED' }],
    } as unknown as ReturnType<typeof readReportSeal>)
  const review = vi.mocked(readPublishedTriage)
  const reviewed = (value: object | null) =>
    review.mockResolvedValue(value && ({ finding: value } as Awaited<ReturnType<typeof readPublishedTriage>>))
  seal('journey')
  reviewed(finding)
  expect((await run('journey', { error: wrongText, journey: true })).kind).toBe('BUG')
  for (const unsettled of [{ ...finding, confidence: 'LOW' }, { ...finding, unresolved: true }, null]) {
    reviewed(unsettled)
    expect((await run('journey', { error: wrongText, journey: true })).kind).toBe('UNCLEAR')
  }
  // A finding about another test of the same run says nothing about this one.
  reviewed(finding)
  seal('another-test')
  expect((await run('journey', { error: wrongText, journey: true })).kind).toBe('UNCLEAR')
})

it.each(['BEFORE', 'AFTER'] as const)('distinguishes a failed %s hook from a failed test step', async keyword => {
  const caseId = 'hook-' + keyword
  await createCase(caseId)
  await run(caseId)
  const { reportId } = await run(caseId, { error: 'Check failed' })
  const scenario = await client.reportTestCase.findFirstOrThrow({ where: { reportId } })
  const reportScenarioId = scenario.reportScenarioId!
  await client.reportStep.updateMany({
    where: { reportScenarioId },
    data: { status: keyword === 'BEFORE' ? 'SKIPPED' : 'PASSED', errorMessage: null },
  })
  await client.reportHook.create({
    data: {
      reportScenarioId,
      keyword,
      status: 'FAILED',
      duration: '1',
      errorMessage: keyword === 'BEFORE' ? 'strict mode violation' : wrongText,
    },
  })
  const [recorded] = await readSortedFailures({ targetProjectId, reportId }, client)
  expect(recorded.reportStepId).toBeUndefined()
  expect(recorded.failure.kind).toBe('UNCLEAR')
  expect(recorded.failure.why).toContain('No test step failed')
  expect(recorded.failure.happened).toContain(keyword === 'BEFORE' ? 'setup hook' : 'cleanup hook')
  expect(recorded.failure.next).toContain('run logs')
})

it('does not assume a screenshot was recorded for the failed step', async () => {
  await createCase('no-image')
  const { reportId } = await run('no-image', { error: 'Could not check result' })
  const [recorded] = await readSortedFailures({ targetProjectId, reportId }, client)
  expect(recorded.failure.next).toContain('failed step')
  expect(recorded.failure.next).toContain('compare')
  expect(recorded.failure.next).toContain('page')
  expect(recorded.failure.next).not.toContain('screenshot')
})
