import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { readVerifiedReportFailure } from '@/services/report/failure-explanation'
import { answerRunFailure } from './run-failure-explanation'

vi.mock('@/services/report/failure-explanation', () => ({ readVerifiedReportFailure: vi.fn() }))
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
})
afterAll(async () => {
  await client?.$disconnect()
  if (directory) await rm(directory, { recursive: true, force: true })
})

it('offers separate exact step IDs within a single report and withholds private or mismatched selections', async () => {
  const choices = await answerRunFailure(project, run, undefined, client)
  expect(choices.content).toContain('“Explain step” followed by the failed step ID')
  expect(
    choices.records
      .map(r => r.reportStepId)
      .filter(Boolean)
      .sort(),
  ).toEqual(['guest', 'registered'])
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
  const sources = {
    ...selected,
    testRunId: run,
    reportHash: 'hash-r1',
    attemptId: 'attempt-1',
    evidenceReceiptId: 'receipt-r1',
    scenarioRevisionId: 'scenario-r1',
    approvedStepId: 'approved-step',
    approvalId: 'approved-r1',
  }
  verify.mockResolvedValue({
    evidenceKey: 'key',
    explanation: {
      expected: 'Original expectation',
      observed: 'Sealed observation',
      uncertainty: 'Cause unknown',
      nextStep: 'Inspect the fixture.',
      sources,
    },
  })
  const result = await answerRunFailure(project, run, selected, client)
  expect(verify.mock.calls[0]?.[0]).toEqual({ targetProjectId: project, ...selected })
  for (const text of [
    'Original expectation',
    'Sealed observation',
    'receipt-r1',
    'scenario-r1',
    'approved-r1',
    'attempt-1',
    'hash-r1',
  ])
    expect(result.content).toContain(text)
  expect(result.records[1]).toMatchObject({ kind: 'REPORT', id: 'report', reportStepId: 'guest' })
  verify.mockResolvedValue(null)
  const stale = await answerRunFailure(project, run, selected, client)
  expect(stale.content).toContain('could not be verified')
  expect(stale.content).not.toContain('Original expectation')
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
