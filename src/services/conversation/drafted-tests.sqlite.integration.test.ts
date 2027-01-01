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

async function propose(targetProjectId: string, draft: object, status = 'ok') {
  const result = await chat.bindProjectChatTools(targetProjectId).execute('save_drafted_tests', JSON.stringify(draft))
  expect(result.status).toBe(status)
  if (result.status !== 'ok' || !result.result.records.length)
    return {
      text: result.status === 'ok' ? result.result.text : '',
      records: [],
      proposal: undefined,
      scope: undefined,
      confirm: undefined,
    }
  expect(result.requiresReview).toBe(true)
  expect(result.projection).toEqual({ status: 'local_only' })
  const proposal = result.result.records[0]!.testDraft!
  const message = await client.projectConversationMessage.create({
    data: {
      conversation: { create: { title: 'Draft', targetProjectId } },
      ordinal: 1,
      role: 'APPRAISE',
      turnId: 'turn',
      content: result.result.text,
      recordsJson: JSON.stringify(result.result.records),
    },
  })
  const scope = { targetProjectId, conversationId: message.conversationId, messageId: message.id }
  return { ...result.result, proposal, scope, confirm: () => drafts.confirmDraftedTests(scope, proposal.reviewHash) }
}
async function save(targetProjectId: string, draft: object, status = 'ok') {
  const offered = await propose(targetProjectId, draft, status)
  if (!offered.confirm) return { text: offered.text, records: [] }
  const result = await offered.confirm()
  return { text: result.content, records: result.records }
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
  expect((await words(first.records[1]!))![0]).toBe('Step text hidden')
  const login = await client.testCaseStep.findFirstOrThrow({ where: { testCaseId: first.records[1]!.id, order: 1 } })
  expect(JSON.parse(login.invocationJson).inputs).toEqual({ url: '/login?a=1' })
  expect(await client.projectConversationMessage.count({ where: { recordsJson: { contains: 'hunter2' } } })).toBe(0)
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
  expect(second.text).toContain('already has a test')
  const renamed = await save('shop', {
    suite: 'Checkout',
    tests: [{ title: 'Different title', steps: [open, order, thanks] }],
  })
  expect(renamed.text).toContain('already has a test')
  expect(await testCount('shop')).toBe(2)
  const next = await save('shop', {
    suite: 'checkout',
    tests: [{ title: 'Another purchase', steps: [{ ...open, value: '/cart' }, order, thanks] }],
  })
  expect(next.text).toContain('Saved “Another purchase” in the “Checkout” suite.')
  const click = await client.testCaseStep.findFirstOrThrow({ where: { testCaseId: next.records[0]!.id, order: 2 } })
  expect(JSON.parse(click.invocationJson).inputs.target).toBe(button.id)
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
  const existingSuite = await suites.createTestSuiteFromInput({ name: 'Shop', moduleId: shop.id }, 'journeys')
  const { builtInStep } = await import('@/services/authoring/built-in-step')
  const originalCase = await cases.createTestCaseFromInput(
    {
      title: 'The shop',
      description: 'Original locked scenario',
      flowBlocks: [],
      testSuiteIds: [existingSuite.id],
      steps: [builtInStep('browser.navigation.goto', 'Open the shop', { url: '/shop' }, 1)],
    },
    'journeys',
  )
  const retained = () =>
    client.testCase.findUniqueOrThrow({ where: { id: originalCase.id }, include: { TestSuite: true, steps: true } })
  const snapshot = await retained()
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
  const original = await client.testSuite.findFirstOrThrow({ where: { ...scope, name: 'Shop' } })
  const offer = await propose('journeys', checkShop)
  expect(offer.proposal?.preview[0]).toMatchObject({
    modulePath: 'Shop',
    suiteName: 'Shop (Chat draft)',
    newSuite: true,
    locked: true,
  })
  const [saved] = (await offer.confirm!()).records
  expect(await client.testSuite.findUnique({ where: { id: original.id } })).toEqual(original)
  expect(saved!.id).not.toBe(originalCase.id)
  expect(await retained()).toEqual(snapshot)
  expect(await client.testCase.count({ where: { ...scope, TestSuite: { some: { id: original.id } } } })).toBe(1)
  const added = { title: 'By hand', description: '', steps: [], flowBlocks: [] }
  const chatSuite = await client.testSuite.findFirstOrThrow({
    where: { ...scope, name: 'Shop (Chat draft)', moduleId: shop.id },
  })
  expect(await client.testSuite.count({ where: { ...scope, name: 'Shop' } })).toBe(1)
  expect(await drafts.readTestPreview('journeys', saved!.id)).toMatchObject({
    placements: [{ moduleId: shop.id, suiteId: chatSuite.id, suiteName: 'Shop (Chat draft)' }],
  })
  await expect(cases.createTestCaseFromInput({ ...added, testSuiteIds: [original.id] }, 'journeys')).rejects.toThrow(
    locked,
  )
  await cases.createTestCaseFromInput({ ...added, testSuiteIds: [chatSuite.id] }, 'journeys')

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
  const remaining = await cases.listTestCases('journeys')
  expect(remaining.find(row => row.id === originalCase.id)?.outsideJourneys).toBe(false)
  expect(remaining.filter(row => row.id !== originalCase.id).map(row => row.outsideJourneys)).toEqual([true, true])
  expect(await retained()).toEqual(snapshot)

  // A Journey picks its destination and pages only from what stays locked.
  const registry = await readDiscoveryRegistries('journeys', client)
  expect(registry.modules.map(row => row.id)).toEqual([shop.id])
  expect(registry.locatorGroups.map(row => row.id)).toEqual([group.id])
})

async function expectExactActions(
  record: ConversationRecord,
  preview: Awaited<ReturnType<typeof drafts.readTestPreview>>,
  proposed: NonNullable<ConversationRecord['testDraft']>['preview'][number]['tests'][number]['steps'],
) {
  const stored = await client.testCaseStep.findMany({ where: { testCaseId: record.id }, orderBy: { order: 'asc' } })
  expect(stored).toHaveLength(4)
  for (const [stepIndex, step] of stored.entries()) {
    const proposal = proposed[stepIndex]!.invocation
    const invocation = JSON.parse(step.invocationJson)
    expect(invocation.step).toEqual(proposal.step)
    expect(preview!.steps[stepIndex]!.action).toMatchObject({ ...proposal.step, resolved: true })
    if (!stepIndex) expect(invocation.inputs).toEqual({ url: '/shop' })
  }
}

it('reviews one exact multi-module batch without writing assets, then saves it once in the displayed project', async () => {
  const { createModule } = await import('@/services/module/module-service')
  const { createTestSuiteFromInput } = await import('@/services/test-suite/test-suite-service')
  const { ROOT_MODULE_UUID } = await import('@/constants/form-opts/module-form-opts')
  await project('portfolio', [])
  await project('isolated', [])
  const parent = await createModule({ name: 'Web', parentId: ROOT_MODULE_UUID }, 'portfolio')
  const existing = await createModule({ name: 'Store', parentId: parent.id }, 'portfolio')
  await createTestSuiteFromInput({ name: 'Checkout', moduleId: existing.id }, 'portfolio')
  const current = await client.testSuite.findFirstOrThrow({ where: { moduleId: existing.id } })
  const group = (module: string, suite: string, title: string) => ({
    module,
    suite,
    tests: [{ title, steps: [open, order, password, thanks] }],
  })
  const offer = await propose('portfolio', {
    groups: [
      group('web / store', 'checkout', 'Web checkout'),
      group('Mobile', 'Checkout', 'Mobile checkout'),
      group('Mobile', 'Payment', 'Pay using a phone'),
    ],
  })
  expect(offer.proposal?.preview).toMatchObject([
    { modulePath: 'Web / Store', suiteName: 'Checkout', newModule: false, newSuite: false },
    { modulePath: 'Mobile', suiteName: 'Checkout', newModule: true, newSuite: true },
    { modulePath: 'Mobile', suiteName: 'Payment', newModule: true, newSuite: true },
  ])
  expect(JSON.stringify(offer)).not.toContain('hunter2')
  const targetProjectId = 'portfolio'
  expect(await testCount(targetProjectId)).toBe(0)
  expect(await client.module.count({ where: { targetProjectId } })).toBe(2)
  expect(await client.testSuite.count({ where: { targetProjectId } })).toBe(1)
  expect(await client.locatorGroup.count({ where: { targetProjectId } })).toBe(0)
  await expect(
    drafts.confirmDraftedTests({ ...offer.scope!, targetProjectId: 'isolated' }, offer.proposal!.reviewHash),
  ).rejects.toThrow('changed')
  await expect(drafts.confirmDraftedTests(offer.scope!, '0'.repeat(64))).rejects.toThrow('changed')
  expect(await testCount(targetProjectId)).toBe(0)
  const saved = await offer.confirm!()
  expect(saved.records).toHaveLength(3)
  expect(await testCount(targetProjectId)).toBe(3)
  expect(await client.module.count({ where: { targetProjectId } })).toBe(3)
  expect(await client.testSuite.count({ where: { targetProjectId } })).toBe(3)
  expect(await client.locatorGroup.count({ where: { targetProjectId } })).toBe(2)
  expect(await client.locator.count({ where: { targetProjectId } })).toBe(6)
  const message = await client.projectConversationMessage.findUniqueOrThrow({ where: { id: offer.scope!.messageId } })
  expect(JSON.parse(message.recordsJson!)).toEqual(saved.records)
  for (const [index, record] of saved.records.entries()) {
    const preview = await drafts.readTestPreview(targetProjectId, record.id)
    expect(preview?.reviewed).toBe(false)
    expect(preview?.placements).toEqual([
      expect.objectContaining(
        index === 0
          ? { moduleId: existing.id, moduleName: 'Web / Store', suiteId: current.id }
          : { moduleName: 'Mobile', suiteName: index === 1 ? 'Checkout' : 'Payment' },
      ),
    ])
    await expectExactActions(record, preview, offer.proposal!.preview[index]!.tests[0]!.steps)
    expect(preview!.steps[2]!.action?.parameters[0]?.value).toBe('Hidden value')
    expect(await drafts.readTestPreview('isolated', record.id)).toBeNull()
  }
  await expect(offer.confirm!()).rejects.toThrow('changed')
  expect(await testCount(targetProjectId)).toBe(3)
  expect(
    (await propose(targetProjectId, { suite: 'Checkout', tests: group('Mobile', 'Checkout', 'Test').tests })).text,
  ).toContain('multiple modules')
})

it('refuses ambiguous paths, duplicate suites and stale replacement identities before writing anything', async () => {
  await project('taxonomy', [])
  const targetProjectId = 'taxonomy'
  const group = { module: 'Store', suite: 'Checkout', tests: [{ title: 'Pay by card', steps: [open, order, thanks] }] }
  const create = (name: string, parentId?: string) =>
    client.module.create({ data: { name, parentId, targetProjectId } })
  const web = await create('Web'),
    mobile = await create('Mobile')
  const store = await create('Store', web.id)
  await create('Store', mobile.id)
  expect((await propose(targetProjectId, group)).text).toContain('ambiguous')
  expect((await propose(targetProjectId, { ...group, module: 'Missing / Store' })).text).toContain('missing')
  const scoped = { ...group, module: 'Web / Store' }
  const suite = () => client.testSuite.create({ data: { moduleId: store.id, name: group.suite, targetProjectId } })
  const original = await suite()
  const offer = await propose(targetProjectId, { groups: [{ ...group, module: 'New module' }, scoped] })
  expect(offer.proposal?.preview[1]).toMatchObject({ modulePath: 'Web / Store', newSuite: false })
  await suite()
  expect((await propose(targetProjectId, scoped)).text).toContain('ambiguous')
  await client.testSuite.delete({ where: { id: original.id } })
  await expect(offer.confirm!()).rejects.toThrow('changed')
  expect(await testCount(targetProjectId)).toBe(0)
  expect(await client.module.count({ where: { targetProjectId } })).toBe(4)
  expect(await client.testSuite.count({ where: { targetProjectId } })).toBe(1)
})

it('refuses literal fill when a reused neutral control becomes a password selector, including after review', async () => {
  const target = 'protected-chat'
  await project(target, [])
  const draft = (title: string, value: string) => ({
    suite: 'Accounts',
    tests: [{ title, steps: [open, { do: 'fill', element: 'text field', name: 'Login', value }, thanks] }],
  })
  await save(target, draft('Enter account name', 'sample'))
  const control = await client.locator.findFirstOrThrow({
    where: { targetProjectId: target, name: { contains: 'Login' } },
  })
  const second = draft('Change name', 'sensitive-test-value')
  const pending = await propose(target, second)
  await client.locator.update({ where: { id: control.id }, data: { value: 'input[type=password]' } })
  await expect(pending.confirm!()).rejects.toThrow()
  const rejected = await propose(target, second)
  expect(rejected.text).toContain('configured password')
  expect(JSON.stringify(rejected)).not.toContain('sensitive-test-value')
  expect(await testCount(target)).toBe(1)
})

it('pins the reviewed engine and exact Selenium controls before saving a Chat draft', async () => {
  const targetProjectId = 'shop-selenium'
  await project(targetProjectId, ['Local'])
  const where = { id: targetProjectId }
  await client.targetProject.update({ where, data: { automationFramework: 'PLAYWRIGHT' } })
  const draft = {
    module: 'Orders',
    suite: 'Checkout',
    tests: [{ title: 'Complete an order', steps: [open, { ...order, name: 'Place order' }, thanks] }],
  }
  const stale = await propose(targetProjectId, draft)
  await client.targetProject.update({ where, data: { automationFramework: 'SELENIUM' } })
  await expect(stale.confirm!()).rejects.toThrow(/changed/)
  expect(await testCount(targetProjectId)).toBe(0)
  const proposed = await propose(targetProjectId, draft)
  expect(proposed.proposal?.preview[0]?.tests[0]?.steps[1]?.words).toContain('exact aria-label')
  expect(await client.locator.count({ where: { targetProjectId } })).toBe(0)
  await proposed.confirm!()
  const locators = await client.locator.findMany({ where: { targetProjectId }, select: { value: true } })
  expect(locators.map(row => row.value).sort()).toEqual([
    'button[aria-label="Place order"]',
    'selenium-text="Thank you"',
  ])
  const stored = await client.locator.findFirstOrThrow({
    where: { targetProjectId, value: 'button[aria-label="Place order"]' },
  })
  await client.locator.update({ where: { id: stored.id }, data: { value: 'role=button[name="Place order"i]' } })
  const denied = await propose(targetProjectId, { ...draft, suite: 'Repeat order' })
  expect(denied.text).toContain('compatible Selenium CSS')
  expect(await testCount(targetProjectId)).toBe(1)
})

it.each(['PLAYWRIGHT', 'SELENIUM'] as const)(
  'rejects a renamed text assertion target before review and at confirmation in %s',
  async automationFramework => {
    const targetProjectId = 'changed-text-' + automationFramework
    await project(targetProjectId, [])
    await client.targetProject.update({ where: { id: targetProjectId }, data: { automationFramework } })
    const draft = (suite: string, kind: string) => ({
      module: 'Orders',
      suite,
      tests: [{ title: 'Check order result', steps: [open, { ...thanks, do: kind }] }],
    })
    await save(targetProjectId, draft('Original', 'see_text'))
    const row = await client.locator.findFirstOrThrow({ where: { targetProjectId, name: 'text “Thank you”' } })
    const pending = await propose(targetProjectId, draft('Pending', 'not_see_text'))
    expect(pending.proposal).toBeDefined()
    const differentText =
      automationFramework === 'SELENIUM' ? 'selenium-text="Wrong message"' : ':text("Wrong message"):visible >> nth=0'
    for (const value of ['#result', differentText]) {
      await client.locator.update({ where: { id: row.id }, data: { value } })
      await expect(pending.confirm!()).rejects.toThrow(/changed/)
      for (const kind of ['see_text', 'not_see_text']) {
        const denied = await propose(targetProjectId, draft('Another suite', kind))
        expect(denied.text).toContain('no longer checks the requested words')
        expect(denied.proposal).toBeUndefined()
      }
    }
    expect(await testCount(targetProjectId)).toBe(1)
  },
)
