import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'

const launch = vi.hoisted(() => vi.fn())
vi.mock('@/services/test-run/runtime-capsule-test-run-service', () => ({
  RuntimeCapsuleTestRunService: class {
    startIndependentAuthored = launch
  },
}))

const targetProjectId = 'project-orders'
let workspace: string
let client: PrismaClient
let service: typeof import('./saved-test-run')
let ordinal = 0

const goto = ['browser.navigation.goto', { url: '/' }] as const
const click = ['browser.mouse.click', { target: 'button' }] as const

async function saveTest(title: string, suiteId: string, steps: readonly (typeof goto | typeof click)[]) {
  await client.testCase.create({
    data: {
      id: title,
      title,
      description: '',
      targetProjectId,
      TestSuite: { connect: { id: suiteId } },
      steps: {
        create: steps.map(([id, inputs], index) => {
          const definition = builtInStepDefinitions.find(item => item.identity.id === id)!
          const step = { id, version: '1', definitionHash: computeStepReferenceHash(definition) }
          return {
            order: index + 1,
            label: id,
            gherkinStep: id,
            icon: 'MOUSE' as const,
            invocationJson: JSON.stringify({ step, inputs }),
          }
        }),
      },
    },
  })
}

async function saveReply(records: ConversationRecord[]) {
  ordinal += 1
  const message = await client.projectConversationMessage.create({
    data: {
      conversationId: 'chat',
      ordinal,
      role: 'APPRAISE',
      turnId: `turn-${ordinal}`,
      content: 'Reply',
      recordsJson: JSON.stringify(records),
    },
  })
  return { targetProjectId, conversationId: 'chat', messageId: message.id }
}
const savedRecords = async (messageId: string): Promise<ConversationRecord[]> =>
  JSON.parse((await client.projectConversationMessage.findUniqueOrThrow({ where: { id: messageId } })).recordsJson!)

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'saved-test-run-'))
  const file = join(workspace, 'test.db')
  await copyMigratedTestDatabase(file)
  vi.stubEnv('DATABASE_URL', `file:${file}?connection_limit=1`)
  vi.resetModules()
  client = (await import('@/config/db-config')).default
  service = await import('./saved-test-run')
  const { ensureBuiltInStepDefinitionReadiness } = await import('@/services/step-definition/built-in-readiness-service')
  await ensureBuiltInStepDefinitionReadiness(client)
  await client.targetProject.create({
    data: {
      id: targetProjectId,
      displayName: 'Orders',
      canonicalIdentity: 'url:http://127.0.0.1:1',
      fingerprint: 'orders',
      kind: 'LOCAL_WORKSPACE',
      automationFramework: 'PLAYWRIGHT',
      environments: { create: { id: 'staging', name: 'Staging', baseUrl: 'http://127.0.0.1:1' } },
      modules: { create: { id: 'module', name: 'Orders' } },
      conversations: { create: { id: 'chat', title: 'Chat' } },
    },
  })
  for (const id of ['Reading', 'Checkout smoke', 'Checkout full'])
    await client.testSuite.create({ data: { id, name: id, targetProjectId, moduleId: 'module' } })
  await saveTest('Home opens', 'Reading', [goto])
  await saveTest('Order is placed', 'Checkout smoke', [goto, click])
  await saveTest('Unfinished', 'Checkout smoke', [])
}, 60_000)

afterAll(async () => {
  await client.$disconnect()
  vi.unstubAllEnvs()
  await rm(workspace, { recursive: true, force: true })
})

it('finds one suite or test by name and asks when the name or environment is unclear', async () => {
  const run = (request: Parameters<typeof service.answerSavedTestRun>[1]) =>
    service.answerSavedTestRun(targetProjectId, request)
  expect((await run({ scope: 'suite', name: 'checkout SMOKE' })).records).toEqual([
    { kind: 'TEST_SUITE', id: 'Checkout smoke', title: 'Checkout smoke', savedRun: { environmentId: 'staging' } },
  ])
  expect((await run({ scope: 'any', name: 'order is' })).records[0]).toMatchObject({ kind: 'TEST_CASE' })
  const several = await run({ scope: 'suite', name: 'checkout' })
  expect(several.records).toHaveLength(2)
  expect(several.records.some(record => record.savedRun)).toBe(false)
  expect((await run({ scope: 'test', name: 'missing' })).content).toContain('couldn’t find')
  expect((await run({ scope: 'all', name: '', environmentName: 'Production' })).content).toContain('“Staging”')

  await client.environment.create({
    data: { id: 'live', name: 'Live', baseUrl: 'http://127.0.0.1:2', targetProjectId },
  })
  const unclear = await run({ scope: 'suite', name: 'Reading' })
  expect(unclear.content).toContain('Which environment')
  expect(unclear.records).toEqual([])
  await client.environment.delete({ where: { id: 'live' } })
})

it('starts at once only when every test just opens and reads pages, and only one run per reply', async () => {
  const reading = await saveReply(
    (await service.answerSavedTestRun(targetProjectId, { scope: 'suite', name: 'Reading' })).records,
  )
  await Promise.all([service.startReadingTestRun(reading), service.startReadingTestRun(reading)])
  expect(await client.testRun.count()).toBe(1)
  const [started, link] = await savedRecords(reading.messageId)
  const run = await client.testRun.findFirstOrThrow({ include: { testCases: true } })
  expect(run).toMatchObject({ name: 'Reading', environmentId: 'staging', testCases: [{ testCaseId: 'Home opens' }] })
  expect(started?.savedRun).toEqual({ environmentId: 'staging', testRunId: run.id })
  expect(link).toMatchObject({ kind: 'TEST_RUN', id: run.id })

  const changing = await saveReply(
    (await service.answerSavedTestRun(targetProjectId, { scope: 'suite', name: 'Checkout smoke' })).records,
  )
  await service.startReadingTestRun(changing)
  expect(await client.testRun.count()).toBe(1)
})

it('runs what the person reviewed and refuses a list that changed since', async () => {
  const reply = await saveReply(
    (await service.answerSavedTestRun(targetProjectId, { scope: 'suite', name: 'Checkout smoke' })).records,
  )
  const [record] = await savedRecords(reply.messageId)
  const shown = (await service.reviewSavedTests(targetProjectId, record!))!
  expect(shown.tests).toMatchObject([{ title: 'Order is placed', mayChangeData: true }])
  expect(shown.leftOut).toBe(1)
  await saveTest('Order is deleted', 'Checkout smoke', [goto, click])
  const before = await client.testRun.count()
  await expect(service.startReviewedTestRun(reply, shown.hash)).rejects.toThrow('changed')
  await expect(
    service.startReviewedTestRun({ ...reply, targetProjectId: 'another-project' }, shown.hash),
  ).rejects.toThrow('no longer available')
  expect(await client.testRun.count()).toBe(before)

  const current = (await service.reviewSavedTests(targetProjectId, record!))!
  await service.startReviewedTestRun(reply, current.hash)
  await service.startReviewedTestRun(reply, current.hash)
  expect(await client.testRun.count()).toBe(before + 1)

  const [{ savedRun }] = (await savedRecords(reply.messageId)) as [ConversationRecord]
  const again = await service.answerSavedTestRerun({ targetProjectId, conversationId: 'chat' }, savedRun!.testRunId!)
  expect(again?.records).toEqual([
    { kind: 'TEST_SUITE', id: 'Checkout smoke', title: 'Checkout smoke', savedRun: { environmentId: 'staging' } },
  ])
})

it('lets a provider offer saved tests, even reading ones, without starting them', async () => {
  const { bindProjectChatTools } = await import('./project-chat-tools')
  const before = await client.testRun.count()
  const offer = await bindProjectChatTools(targetProjectId).execute(
    'offer_saved_test_run',
    JSON.stringify({ scope: 'suite', name: 'Reading', environment: '' }),
  )
  expect(offer).toMatchObject({
    requiresReview: true,
    result: { records: [{ kind: 'TEST_SUITE', id: 'Reading', savedRun: { environmentId: 'staging' } }] },
  })
  expect(await client.testRun.count()).toBe(before)
})

it('keeps the reason and lets the person try again when a run cannot be created', async () => {
  const [record] = (await service.answerSavedTestRun(targetProjectId, { scope: 'suite', name: 'Reading' })).records
  const reply = await saveReply([record!])
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', targetProjectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'selenium')
  await service.startReadingTestRun(reply)
  const [failed] = await savedRecords(reply.messageId)
  expect(failed?.savedRun).toEqual({ environmentId: 'staging', failure: expect.stringMatching(/conflicting runner/) })
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', '')
  await service.startReadingTestRun(reply)
  expect((await savedRecords(reply.messageId))[0]?.savedRun?.testRunId).toBeTruthy()
})

it('native Chat preview never auto-starts, refuses stale or missing source and does not call the legacy launcher', async () => {
  vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
  try {
    const reading = await saveReply(
      (await service.answerSavedTestRun(targetProjectId, { scope: 'suite', name: 'Reading' })).records,
    )
    const [record] = await savedRecords(reading.messageId)
    const shown = (await service.reviewSavedTests(targetProjectId, record!))!
    const before = await client.testRun.count()
    const calls = launch.mock.calls.length
    await service.startReadingTestRun(reading)
    await expect(service.startReviewedTestRun(reading, shown.hash)).rejects.toThrow('Review the exact native source')
    await expect(service.prepareReviewedNativeChatRun(reading, '0'.repeat(64))).rejects.toThrow('changed')
    await expect(
      service.prepareReviewedNativeChatRun({ ...reading, targetProjectId: 'another-project' }, shown.hash),
    ).rejects.toThrow('no longer available')
    const changing = await saveReply(
      (await service.answerSavedTestRun(targetProjectId, { scope: 'suite', name: 'Checkout smoke' })).records,
    )
    const [changingRecord] = await savedRecords(changing.messageId)
    const changeReview = (await service.reviewSavedTests(targetProjectId, changingRecord!))!
    await expect(service.prepareReviewedNativeChatRun(changing, changeReview.hash)).rejects.toThrow('read-only')
    expect(await client.testRun.count()).toBe(before)
    expect(launch.mock.calls.length).toBe(calls)
  } finally {
    vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', undefined)
  }
})
