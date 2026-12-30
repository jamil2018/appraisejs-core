import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

const fixture = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.db
  },
}))
import { historyScope, lookupHistoryScope, recentChatContext } from './chat-history'
import { bindProjectChatTools } from './project-chat-tools'

let db: PrismaClient
let directory: string
const targetProjectId = 'shop'
const ran = new Date(Date.now() - 60_000)

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-insight-'))
  const database = join(directory, 'test.db')
  await copyMigratedTestDatabase(database)
  db = new PrismaClient({ datasources: { db: { url: `file:${database}?connection_limit=1` } } })
  fixture.db = db
  process.env.SHOP_TEST_PASSWORD = 'correct-horse'
  for (const id of [targetProjectId, 'other']) {
    await createTargetProjectFixture(db, {
      id,
      displayName: id,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: id,
      canonicalPath: join(directory, id),
      fingerprint: id,
    })
    await db.environment.create({
      data: {
        id: `env-${id}`,
        targetProjectId: id,
        name: 'Staging',
        baseUrl: 'https://shop.test',
        passwordEnvironmentVariable: 'SHOP_TEST_PASSWORD',
      },
    })
    await db.module.create({ data: { id: `module-${id}`, name: 'Shop', targetProjectId: id } })
  }
  await db.testSuite.create({
    data: { id: 'smoke', name: 'Smoke', moduleId: 'module-shop', targetProjectId },
  })
  for (const [index, title] of ['Login', 'Search', 'Cart', 'Checkout', 'Profile', 'Refund', 'Never run'].entries())
    await db.testCase.create({
      data: {
        id: `case-${index}`,
        title,
        description: '',
        targetProjectId,
        ...(index < 4 && { TestSuite: { connect: { id: 'smoke' } } }),
        steps: {
          create: [
            {
              order: 0,
              gherkinStep: `Given the ${title} page is open`,
              icon: 'NAVIGATION',
              label: '',
              invocationJson: '{}',
            },
          ],
        },
      },
    })
  const run = async (id: string, startedAt: Date, failing: number[], projectId = targetProjectId) => {
    await db.testRun.create({
      data: {
        id,
        name: `Nightly ${id}`,
        targetProjectId: projectId,
        environmentId: `env-${projectId}`,
        status: 'COMPLETED',
        result: failing.length ? 'FAILED' : 'PASSED',
        startedAt,
        completedAt: new Date(startedAt.getTime() + 12_500),
      },
    })
    if (projectId !== targetProjectId) return
    for (let index = 0; index < 6; index++)
      await db.testRunTestCase.create({
        data: {
          id: `${id}-${index}`,
          testRunId: id,
          testCaseId: `case-${index}`,
          testSuiteId: index < 4 ? 'smoke' : null,
          status: 'COMPLETED',
          result: failing.includes(index) ? 'FAILED' : 'PASSED',
        },
      })
  }
  await run('older', new Date(ran.getTime() - 86_400_000 * 20), [3])
  await run('newest', ran, [2, 3])
  await run('foreign', new Date(), [1], 'other')
  await db.report.create({
    data: {
      id: 'report',
      name: 'Report',
      testRunId: 'newest',
      targetProjectId,
      features: {
        create: {
          name: 'Shop',
          uri: 'shop.feature',
          line: 1,
          keyword: 'Feature',
          scenarios: {
            create: {
              id: 'reported',
              name: 'Checkout',
              line: 2,
              keyword: 'Scenario',
              type: 'scenario',
              cucumberId: 'checkout',
              steps: {
                create: {
                  keyword: 'THEN',
                  name: 'the total is 12 [operation 6: assert text]',
                  status: 'FAILED',
                  duration: '1',
                  order: 1,
                  errorMessage: 'Expected 12 but the page showed 0 after signing in with correct-horse',
                },
              },
            },
          },
        },
      },
      testCases: {
        create: { testCaseId: 'case-3', testRunTestCaseId: 'newest-3', reportScenarioId: 'reported', duration: '1' },
      },
    },
  })
})
afterAll(async () => {
  delete process.env.SHOP_TEST_PASSWORD
  await db.$disconnect()
  await rm(directory, { recursive: true, force: true })
})

async function ask(name: string, args: object) {
  const result = await bindProjectChatTools(targetProjectId, { shareResults: true }).execute(name, JSON.stringify(args))
  if (result.status !== 'ok' || result.projection.status !== 'ok') throw new Error(`No shared result: ${result.status}`)
  // The facts are whatever the lookup read, so each test names the fields it needs.
  return { ...result, facts: (result.projection.data as { facts: Record<string, never> }).facts }
}

it('tells the provider how many scenarios passed in the latest run, which failed and why', async () => {
  const { facts, result, shared } = await ask('read_test_run', { run: 'latest' })
  expect(shared).toBe(true)
  expect(facts).toMatchObject({
    runId: 'newest',
    environment: 'Staging',
    durationSeconds: 12.5,
    scenarioCounts: { total: 6, passed: 4, failed: 2, noResult: 0 },
  })
  const failed = (facts.scenarios as Array<{ title: string; result: string; failedSteps?: unknown[] }>).filter(
    row => row.result === 'FAILED',
  )
  expect(failed.map(row => row.title).sort()).toEqual(['Cart', 'Checkout'])
  expect(failed.find(row => row.title === 'Checkout')?.failedSteps?.[0]).toMatchObject({
    step: 'the total is 12',
    error: 'Expected 12 but the page showed 0 after signing in with [REDACTED]',
  })
  expect(result.text).toContain('4 of 6 scenarios passed, 2 failed.')
  expect(result.records.map(({ kind, id }) => [kind, id])).toEqual([
    ['TEST_RUN', 'newest'],
    ['REPORT', 'report'],
  ])
})

it('filters and totals runs by period and result', async () => {
  const any = { days: 0, result: 'ANY', environment: '', test: '', limit: 1 }
  expect((await ask('list_test_runs', any)).facts).toMatchObject({
    matchingRuns: 2,
    scenarioResultsAcrossMatchingRuns: { PASSED: 9, FAILED: 3 },
    runsNewestFirst: [{ runId: 'newest', scenarios: { passed: 4 } }],
  })
  expect((await ask('list_test_runs', { ...any, days: 7 })).facts).toMatchObject({ matchingRuns: 1 })
  expect((await ask('list_test_runs', { ...any, environment: 'production' })).facts).toMatchObject({ matchingRuns: 0 })
})

it('finds the tests in a suite, the ones never run and the ones that fail most', async () => {
  const all = { name: '', suite: '', status: 'any', sort: 'name', limit: 50 }
  const titles = async (args: object) =>
    ((await ask('list_test_scenarios', { ...all, ...args })).facts.scenarios as Array<{ title: string }>).map(
      row => row.title,
    )
  expect(await titles({ suite: 'smoke' })).toEqual(['Cart', 'Checkout', 'Login', 'Search'])
  expect(await titles({ status: 'never_run' })).toEqual(['Never run'])
  expect(await titles({ status: 'sometimes_fails' })).toEqual(['Cart'])
  expect(await titles({ sort: 'most_failures', limit: 1 })).toEqual(['Checkout'])
  expect((await ask('read_test_scenario', { scenario: 'checkout' })).facts).toMatchObject({
    steps: ['Given the Checkout page is open'],
    latestResults: [{ result: 'FAILED' }, { result: 'FAILED' }],
  })
})

it('reports a run whose log is gone, and never reads another project', async () => {
  expect((await ask('read_run_log', { run: 'newest', part: 'end' })).facts).toEqual({ log: 'unavailable' })
  expect((await ask('read_test_run', { run: 'foreign' })).facts).toEqual({ found: false })
  const overview = await ask('read_project_overview', {})
  expect(overview.facts).toMatchObject({ savedScenarios: 7, runs: 2, suites: [{ name: 'Smoke', scenarios: 4 }] })
})

it('gives the next message an answer written from lookups, but not one Appraise kept to itself', async () => {
  const scope = historyScope('CHATGPT', 'account')
  const chat = await db.projectConversation.create({ data: { targetProjectId, title: 'Chat' } })
  const say = async (turn: number, saved: string, answer: string) => {
    const base = { conversationId: chat.id, turnId: `turn-${turn}` }
    await db.projectConversationMessage.create({
      data: { ...base, ordinal: turn * 2 - 1, role: 'USER', content: `Question ${turn}` },
    })
    const message = await db.projectConversationMessage.create({
      data: {
        ...base,
        ordinal: turn * 2,
        role: 'APPRAISE',
        content: `ChatGPT reply · model\n\n${answer}`,
        ...(turn < 3 && { recordsJson: '[{"kind":"TEST_RUN","id":"newest","title":"Run"}]' }),
      },
    })
    await db.chatTurn.create({
      data: {
        messageId: message.id,
        conversationId: chat.id,
        generation: `generation-${turn}`,
        state: 'completed',
        historyScope: saved,
        expiresAt: new Date(),
      },
    })
    return message.id
  }
  await say(1, 'excluded', 'Local summary')
  await say(2, lookupHistoryScope(scope), '4 of 6 passed.')
  const messageId = await say(3, scope, 'pending')
  const context = await recentChatContext(
    db,
    { project: targetProjectId, conversation: chat.id, messageId, generation: 'generation-3' },
    'CHATGPT',
    scope,
  )
  // The provider session saw the lookup request only, so it must not be resumed.
  expect(context).toEqual({
    history: [
      { role: 'user', content: 'Question 2' },
      { role: 'assistant', content: '4 of 6 passed.' },
    ],
  })
})
