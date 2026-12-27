import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { readVerifiedReportFailure } from '@/services/report/failure-explanation'
import { readSortedFailures } from '@/services/report/sorted-failures'
import { answerRunFailure, answerRunFailures } from './run-failure-explanation'

vi.mock('@/services/report/failure-explanation', () => ({ readVerifiedReportFailure: vi.fn() }))
vi.mock('@/services/report/sorted-failures', () => ({ readSortedFailures: vi.fn() }))
const sort = vi.mocked(readSortedFailures)
const verify = vi.mocked(readVerifiedReportFailure)
const project = 'checkout'
const run = 'run-completed'
let directory: string
let client: PrismaClient
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chat-failure-'))
  const db = join(directory, 'app.db')
  await copyMigratedTestDatabase(db)
  client = new PrismaClient({ datasources: { db: { url: `file:${db}` } } })
  await createTargetProjectFixture(client, {
    id: project,
    kind: 'LOCAL_WORKSPACE',
    displayName: 'Checkout',
    canonicalIdentity: directory,
    fingerprint: project,
  })
  const env = await client.environment.create({
    data: { targetProjectId: project, name: 'Fixture', baseUrl: 'http://127.0.0.1' },
  })
  for (const [id, status, evidenceHealth] of [
    [run, 'COMPLETED', 'valid'],
    ['missing', 'COMPLETED', 'invalid_missing_report'],
    ['pending', 'RUNNING', 'invalid_missing_report'],
    ['infra', 'COMPLETED', 'infrastructure_failure'],
    ['cancelled', 'CANCELLED', 'invalid_empty_run'],
  ] as const) {
    await client.testRun.create({
      data: {
        id,
        intent: 'QUALITY_JOURNEY',
        status,
        evidenceHealth,
        result: status === 'COMPLETED' ? 'FAILED' : 'PENDING',
        name: id,
        targetProjectId: project,
        environmentId: env.id,
      },
    })
  }
  await client.report.create({
    data: {
      id: 'report',
      name: 'Historical',
      testRunId: run,
      targetProjectId: project,
      features: {
        create: {
          keyword: 'Feature',
          name: 'Checkout',
          uri: 'checkout.feature',
          line: 1,
          scenarios: {
            create: ['guest', 'registered'].map((check, i) => ({
              keyword: 'Scenario',
              type: 'scenario',
              line: i + 2,
              name: check,
              cucumberId: check,
              steps: {
                create: {
                  id: check,
                  order: 0,
                  name: 'Confirm purchase',
                  status: 'FAILED',
                  duration: '1',
                  keyword: 'THEN',
                  errorMessage: 'secret=DO_NOT_COPY',
                },
              },
            })),
          },
        },
      },
    },
  })
})
beforeEach(() => {
  verify.mockReset()
  sort.mockReset()
  sort.mockResolvedValue([])
})
afterAll(async () => {
  await client?.$disconnect()
  if (directory) await rm(directory, { recursive: true, force: true })
})

const sources = {
  reportId: 'report',
  testRunId: run,
  reportHash: 'hash-r1',
  attemptId: 'attempt-1',
  evidenceReceiptId: 'receipt-r1',
  scenarioRevisionId: 'scenario-r1',
  approvedStepId: 'approved-step',
  approvalId: 'approved-r1',
}
const verified = (reportStepId: string, more = {}) => ({
  evidenceKey: 'key',
  explanation: {
    expected: `Expectation for ${reportStepId}`,
    observed: 'Sealed observation',
    uncertainty: 'Cause unknown',
    nextStep: 'Inspect the fixture.',
    sources: { ...sources, reportStepId, ...more },
  },
})
const sorted = (reportStepId: string) => ({
  testRunTestCaseId: reportStepId,
  reportStepId,
  failure: {
    kind: 'BUG' as const,
    happened: 'The page showed “1047”.',
    why: 'It passed before.',
    next: 'Check the page.',
  },
})

it('explains every failed test of a run in one answer, without asking for an ID', async () => {
  verify.mockImplementation(async ({ reportStepId }) => verified(reportStepId))
  const answer = await answerRunFailure(project, run, undefined, client)
  expect(answer.content).toContain('2 tests failed.')
  expect(answer.content).toContain('1. “guest” failed.')
  expect(answer.content).toContain('Expected: Expectation for guest')
  expect(answer.content).toContain('2. “registered” failed.')
  expect(answer.content).toContain('Expected: Expectation for registered')
  expect(answer.records.slice(1)).toMatchObject([
    { reportStepId: 'guest', title: '1. guest' },
    { reportStepId: 'registered', title: '2. registered' },
  ])
  const several = await answerRunFailures(project, [run, 'infra'], client)
  expect(several.content).toContain('2. The run records an infrastructure failure.')
  expect(several.records).toMatchObject([{ kind: 'REPORT' }, { kind: 'TEST_RUN', id: 'infra' }])
})

it('withholds private or mismatched selections', async () => {
  for (const [scope, selected] of [
    ['foreign', { reportId: 'report', reportStepId: 'guest' }],
    [project, { reportId: 'wrong', reportStepId: 'guest' }],
    [project, { reportId: 'report', reportStepId: 'other' }],
  ] as const) {
    const answer = await answerRunFailure(scope, run, selected, client)
    expect(answer.records).toEqual([])
    expect(answer.content).toContain('unavailable')
  }
  expect(verify).not.toHaveBeenCalled()
})

it('projects verified historical facts without writing an annotation or leaking raw report diagnostics', async () => {
  const selected = { reportId: 'report', reportStepId: 'guest' }
  verify.mockResolvedValue(verified('guest'))
  sort.mockResolvedValue([sorted('guest')])
  const result = await answerRunFailure(project, run, selected, client)
  expect(verify.mock.calls[0]?.[0]).toEqual({ targetProjectId: project, ...selected })
  expect(result.content).toBe(
    [
      '“guest” failed. Likely a bug.',
      'Expected: Expectation for guest',
      'What happened: The page showed “1047”.',
      'Why: It passed before.',
      'Next: Check the page.',
    ].join('\n'),
  )
  // The Journey's own review knows more about what to do next.
  verify.mockResolvedValue(verified('guest', { findingId: 'finding' }))
  expect((await answerRunFailure(project, run, selected, client)).content).toContain('Next: Inspect the fixture.')
  // Sealed evidence that quotes the page says more than the label does.
  const quoted = verified('guest')
  verify.mockResolvedValue({
    ...quoted,
    explanation: { ...quoted.explanation, observed: 'The page title was “Order confirmed”.' },
  })
  expect((await answerRunFailure(project, run, selected, client)).content).toContain(
    'What happened: The page title was “Order confirmed”.',
  )
  expect(result.records[1]).toMatchObject({ kind: 'REPORT', id: 'report', reportStepId: 'guest' })
  verify.mockResolvedValue(null)
  const stale = await answerRunFailure(project, run, selected, client)
  expect(stale.content).toContain('could not be verified')
  expect(stale.content).not.toContain('Expectation for')
  expect(stale.content).not.toContain('DO_NOT_COPY')
  expect(await client.reportFailureExplanation.count()).toBe(0)
})

it.each([
  ['missing', 'report evidence is missing'],
  ['pending', 'pending'],
  ['infra', 'infrastructure failure'],
  ['cancelled', 'cancelled'],
])('keeps %s separate from an assertion failure', async (id, message) => {
  const answer = await answerRunFailure(project, id, undefined, client)
  expect(answer.content).toContain(message)
  expect(answer.records).toEqual([{ kind: 'TEST_RUN', id, title: 'Open run diagnostics' }])
  expect(verify).not.toHaveBeenCalled()
})

it('explains a test that no Journey made from what the run recorded', async () => {
  const where = { id: run }
  await client.testRun.update({ where, data: { intent: 'INDEPENDENT' } })
  try {
    sort.mockResolvedValue([sorted('guest')])
    const answer = await answerRunFailure(project, run, { reportId: 'report', reportStepId: 'guest' }, client)
    expect(answer.content).toBe(
      [
        '“guest” failed. Likely a bug.',
        'Failed step: Confirm purchase',
        'What happened: The page showed “1047”.',
        'Why: It passed before.',
        'Next: Check the page.',
      ].join('\n'),
    )
    expect(verify).not.toHaveBeenCalled()
  } finally {
    await client.testRun.update({ where, data: { intent: 'QUALITY_JOURNEY' } })
  }
})
