import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

vi.mock('@/services/test-run/runtime-capsule-test-run-service', () => ({
  RuntimeCapsuleTestRunService: class {
    async startIndependentAuthored() {}
  },
}))

let workspace: string
let client: PrismaClient
let chat: typeof import('./project-chat-tools')
let drafts: typeof import('./drafted-tests')
let runs: typeof import('./saved-test-run')

const blank = { element: 'none', name: '', value: '' }
const open = { ...blank, do: 'open', value: '/shop' }
const order = { do: 'click', element: 'button', name: 'Place "my" order', value: '' }
const thanks = { ...blank, do: 'see_text', value: 'Thank you' }
const password = { do: 'fill', element: 'password field', name: 'Password', value: 'hunter2' }

async function project(id: string, environments: string[]) {
  await createTargetProjectFixture(client, {
    id,
    displayName: id,
    canonicalIdentity: `url:http://${id}.test`,
    fingerprint: id,
    kind: 'LOCAL_WORKSPACE',
  })
  for (const name of environments)
    await client.environment.create({
      data: { id: `${id}-${name}`, name, baseUrl: `http://${id}.test`, targetProjectId: id },
    })
}

async function save(targetProjectId: string, draft: object, status = 'ok') {
  const result = await chat.bindProjectChatTools(targetProjectId).execute('save_drafted_tests', JSON.stringify(draft))
  expect(result.status).toBe(status)
  return result.status === 'ok' ? result.result : { text: '', records: [] }
}
const testCount = (targetProjectId: string) => client.testCase.count({ where: { targetProjectId } })

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drafted-tests-'))
  const file = join(workspace, 'test.db')
  await copyMigratedTestDatabase(file)
  vi.stubEnv('DATABASE_URL', `file:${file}?connection_limit=1`)
  vi.resetModules()
  client = (await import('@/config/db-config')).default
  const { ensureBuiltInStepDefinitionReadiness } = await import('@/services/step-definition/built-in-readiness-service')
  await ensureBuiltInStepDefinitionReadiness(client)
  chat = await import('./project-chat-tools')
  drafts = await import('./drafted-tests')
  runs = await import('./saved-test-run')
}, 60_000)

afterAll(async () => {
  await client.$disconnect()
  vi.unstubAllEnvs()
  await rm(workspace, { recursive: true, force: true })
})

it('saves drafted tests, previews them, and keeps the preview when the person runs them', async () => {
  await project('shop', ['Staging'])
  const first = await save('shop', {
    suite: 'Checkout',
    tests: [
      { title: 'An order goes through', steps: [open, order, thanks] },
      { title: 'A customer signs in', steps: [{ ...open, value: 'http://shop.test/login?a=1' }, password, thanks] },
    ],
  })
  expect(first.text).toBe('Saved 2 tests in the “Checkout” suite.')
  expect(first.records.map(({ kind, title }) => [kind, title])).toEqual([
    ['TEST_CASE', 'An order goes through'],
    ['TEST_CASE', 'A customer signs in'],
    ['TEST_SUITE', 'Checkout'],
  ])
  expect(await client.testRun.count()).toBe(0)
  const words = async (record: ConversationRecord) =>
    (await drafts.readTestPreview('shop', record.id))?.steps.map(step => step.words)
  expect(await words(first.records[0]!)).toEqual([
    'The user opens /shop',
    'The user clicks the “Place "my" order” button',
    'The page shows “Thank you”',
  ])
  expect((await words(first.records[1]!))![0]).toBe('The user opens /login?a=1')
  // Steps edited later can hold a locator's ID, and the preview shows its name.
  const button = await client.locator.findFirstOrThrow({ where: { value: { contains: 'role=button' } } })
  await client.testCaseStep.updateMany({
    where: { testCaseId: first.records[0]!.id, order: 2 },
    data: { gherkinStep: `When the user clicks ${button.id}` },
  })
  expect((await words(first.records[0]!))![1]).toBe(`The user clicks ${button.name}`)
  // A password is taken from the environment and never stored in the test.
  expect(JSON.stringify(await client.testCaseStep.findMany({ include: { parameters: true } }))).not.toContain('hunter2')

  // The same words in another test use the same control, even after the person corrects its selector.
  await client.locator.updateMany({ where: { value: { contains: 'role=button' } }, data: { value: '#order' } })
  const second = await save('shop', {
    suite: 'checkout',
    tests: [{ title: 'An order goes through', steps: [open, order, thanks] }],
  })
  expect(second.text).toContain('Saved “An order goes through (2)” in the “Checkout” suite.')
  expect(await client.testSuite.count({ where: { targetProjectId: 'shop' } })).toBe(1)
  expect(await client.locator.count({ where: { targetProjectId: 'shop' } })).toBe(3)

  const message = await client.projectConversationMessage.create({
    data: {
      conversation: { create: { title: 'Chat', targetProjectId: 'shop' } },
      ordinal: 1,
      role: 'APPRAISE',
      turnId: 'turn',
      content: first.text,
      recordsJson: JSON.stringify(first.records),
    },
  })
  const review = await runs.reviewSavedTests('shop', first.records[2]!)
  const scope = { targetProjectId: 'shop', conversationId: message.conversationId, messageId: message.id }
  await runs.startReviewedTestRun(scope, review!.hash)
  const { recordsJson } = await client.projectConversationMessage.findUniqueOrThrow({ where: { id: message.id } })
  const records: ConversationRecord[] = JSON.parse(recordsJson!)
  expect(records.map(({ kind, testPreview }) => [kind, testPreview])).toEqual([
    ['TEST_CASE', true],
    ['TEST_CASE', true],
    ['TEST_SUITE', undefined],
    ['TEST_RUN', undefined],
  ])
  expect(records[2]!.savedRun?.testRunId).toBe(records[3]!.id)
})

it('saves nothing from an unfinished or stopped draft and says what is missing', async () => {
  await project('drafts', ['Staging', 'Live'])
  const one = (steps: object[]) => ({ suite: 'Pages', tests: [{ title: 'The shop', steps }] })
  expect((await save('drafts', one([order, thanks]))).text).toContain('needs the page it starts on')
  expect((await save('drafts', one([open, order]))).text).toContain('doesn’t check anything yet')
  expect((await save('drafts', one([{ ...open, value: 'https://other.test/' }, thanks]))).text).toContain(
    'isn’t a page of this project’s site',
  )
  await save('drafts', { ...one([open, thanks]), projectId: 'shop' }, 'invalid')
  const { chatReplyCancellation } = await import('./chat-reply-progress')
  await chatReplyCancellation.run(AbortSignal.abort(), () => save('drafts', one([open, thanks]), 'unavailable'))
  expect(await testCount('drafts')).toBe(0)
  // With two environments the person says where it runs.
  const saved = await save('drafts', one([open, thanks]))
  expect(saved.text).toContain('Run the test “The shop” on “Live”')
  expect(saved.records[0]!.savedRun).toBeUndefined()
})

it('keeps new tests outside Journeys editable and everything a Journey may use locked', async () => {
  const { createModule } = await import('@/services/module/module-service')
  const suites = await import('@/services/test-suite/test-suite-service')
  const cases = await import('@/services/test-case/test-case-service')
  const locators = await import('@/services/locator/locator-service')
  const groups = await import('@/services/locator-group/locator-group-service')
  const { ROOT_MODULE_UUID } = await import('@/constants/form-opts/module-form-opts')
  const { readDiscoveryRegistries } = await import('@/services/coordinator/quality-journey-discovery-prerequisites')
  const scope = { targetProjectId: 'journeys' }
  const locked = 'existing test assets are locked'
  const checkShop = { suite: 'Shop', tests: [{ title: 'The shop', steps: [open, order, thanks] }] }
  await project('journeys', ['Staging'])
  const [earlier] = (await save('journeys', { ...checkShop, suite: 'Drafts' })).records
  const shop = await createModule({ name: 'Shop', parentId: ROOT_MODULE_UUID }, 'journeys')
  await suites.createTestSuiteFromInput({ name: 'Shop', moduleId: shop.id }, 'journeys')
  const group = await groups.createLocatorGroup({ name: 'Shop page', moduleId: shop.id, route: '/shop' }, 'journeys')
  await client.qualityJourney.create({
    data: {
      id: 'journey',
      ...scope,
      rootIdempotencyKey: 'journey',
      rootRequestHash: 'a'.repeat(64),
      activeCycleId: 'cycle',
      stateHash: 'b'.repeat(64),
    },
  })

  // The locked suite has the same name, so Chat starts its own.
  const [saved] = (await save('journeys', checkShop)).records
  const added = { title: 'By hand', description: '', steps: [], flowBlocks: [] }
  const [before, chatSuite] = await client.testSuite.findMany({
    where: { ...scope, name: 'Shop' },
    orderBy: { createdAt: 'asc' },
  })
  await expect(cases.createTestCaseFromInput({ ...added, testSuiteIds: [before!.id] }, 'journeys')).rejects.toThrow(
    locked,
  )
  await cases.createTestCaseFromInput({ ...added, testSuiteIds: [chatSuite!.id] }, 'journeys')

  // A person can also start a suite and a group of their own.
  await suites.createTestSuiteFromInput({ name: 'Mine', moduleId: shop.id }, 'journeys')
  const mine = await client.testSuite.findFirstOrThrow({ where: { ...scope, name: 'Mine' } })
  await cases.createTestCaseFromInput({ ...added, testSuiteIds: [mine.id] }, 'journeys')
  const own = await groups.createLocatorGroup({ name: 'Mine', moduleId: shop.id, route: '/' }, 'journeys')
  const pick = (locatorGroupId: string) =>
    client.$transaction(tx =>
      locators.createLocatorInTransaction(tx, { name: 'Total', value: '#total', locatorGroupId }, 'journeys'),
    )
  await pick(own.id)

  for (const record of [earlier!, saved!]) {
    expect(await drafts.readTestPreview('journeys', record.id)).toMatchObject({ reviewed: false })
    await client.$transaction(tx =>
      cases.renameTestCaseTitleInTransaction(tx, {
        ...scope,
        testCaseId: record.id,
        expectedTitle: 'The shop',
        nextTitle: 'Renamed',
      }),
    )
    await cases.deleteTestCasesByIds([record.id], 'journeys')
  }
  expect((await cases.listTestCases('journeys')).map(row => row.outsideJourneys)).toEqual([true, true])

  // A Journey picks its destination and pages only from what stays locked.
  const registry = await readDiscoveryRegistries('journeys', client)
  expect(registry.modules.map(row => row.id)).toEqual([shop.id])
  expect(registry.locatorGroups.map(row => row.id)).toEqual([group.id])
})
