import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

const holder = vi.hoisted(() => ({ client: undefined as unknown as PrismaClient }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy({}, { get: (_target, key) => Reflect.get(holder.client, key) }),
}))

import { confirmDraftedTests } from '@/services/conversation/drafted-tests'
import { bindProjectChatTools } from '@/services/conversation/project-chat-tools'
import { deleteLocatorGroups } from '@/services/locator-group/locator-group-service'
import { deleteLocators } from '@/services/locator/locator-service'
import { deleteModules } from '@/services/module/module-service'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { deleteTestCasesByIds, listTestCases } from '@/services/test-case/test-case-service'
import { deleteTestRunsByIds, isTestRunNameTaken } from '@/services/test-run/test-run-service'
import { refusedAtStart } from '@/services/test-run/test-run-helpers'

const project = 'project'
let directory: string
let client: PrismaClient
let testCase: string
let suite: string
let locator: { id: string; name: string; locatorGroup: { id: string; moduleId: string } | null }

// Build the immutable Action catalogue once. Each test still drafts, confirms and deletes in its own database.
let template: string
beforeAll(async () => {
  template = await mkdtemp(join(tmpdir(), 'appraise-delete-template-'))
  const database = join(template, 'ready.db')
  await copyMigratedTestDatabase(database)
  const seed = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  try {
    await ensureBuiltInStepDefinitionReadiness(seed)
  } finally {
    await seed.$disconnect()
  }
}, 60_000)

afterAll(async () => {
  await rm(template, { recursive: true, force: true })
})

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-delete-'))
  const database = join(directory, 'test.db')
  await copyFile(join(template, 'ready.db'), database)
  client = holder.client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  await createTargetProjectFixture(client, {
    id: project,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'path:' + directory,
    canonicalPath: directory,
    fingerprint: project,
    displayName: project,
  })
  await client.environment.create({
    data: { id: 'env', name: 'Local', baseUrl: 'http://shop.test', targetProjectId: project },
  })
  const saved = await bindProjectChatTools(project).execute(
    'save_drafted_tests',
    JSON.stringify({
      suite: 'Checkout',
      tests: [
        {
          title: 'Pay by card',
          steps: [
            { do: 'open', element: 'none', name: '', value: '/pay' },
            { do: 'click', element: 'button', name: 'Pay', value: '' },
            { do: 'see_text', element: 'none', name: '', value: 'Thank you' },
          ],
        },
      ],
    }),
  )
  expect(saved.status).toBe('ok')
  if (saved.status !== 'ok') throw new Error('Chat proposal unavailable')
  const message = await client.projectConversationMessage.create({
    data: {
      conversation: { create: { targetProjectId: project, title: 'Draft checkout' } },
      ordinal: 1,
      turnId: 'turn',
      role: 'APPRAISE',
      content: saved.result.text,
      recordsJson: JSON.stringify(saved.result.records),
    },
  })
  await confirmDraftedTests(
    { targetProjectId: project, conversationId: message.conversationId, messageId: message.id },
    saved.result.records[0]!.testDraft!.reviewHash,
  )
  testCase = (await client.testCase.findFirstOrThrow()).id
  suite = (await client.testSuite.findFirstOrThrow()).id
  locator = await client.locator.findFirstOrThrow({ include: { locatorGroup: true } })
})

afterEach(async () => {
  await client.$disconnect()
  await rm(directory, { recursive: true, force: true })
})

async function finishedRun(data: object = {}) {
  await client.testRun.create({
    data: {
      id: 'run',
      runId: 'run-public',
      name: 'Nightly',
      targetProjectId: project,
      environmentId: 'env',
      status: 'COMPLETED',
      result: 'PASSED',
      testCases: { create: { testCaseId: testCase, testSuiteId: suite, status: 'COMPLETED', result: 'PASSED' } },
      ...data,
    },
  })
  await client.runtimeCapsule.create({
    data: {
      id: 'capsule',
      targetProjectId: project,
      testRunId: 'run',
      validationHash: 'sha256:' + 'a'.repeat(64),
      capsuleHash: 'fixture',
      manifestHash: 'fixture',
      manifestJson: '{}',
      storagePath: join(directory, 'run'),
      integrityState: 'ready',
    },
  })
}

it('names the test and the locator when a locator, its group or its module is still in use', async () => {
  const refusal = /“Pay” button”.* used by these test scenarios: “Pay by card”/
  await expect(deleteLocators([locator.id], project)).rejects.toThrow(refusal)
  await expect(deleteLocatorGroups([locator.locatorGroup!.id], project)).rejects.toThrow(refusal)
  await expect(deleteModules([locator.locatorGroup!.moduleId], project)).rejects.toThrow(refusal)

  await deleteTestCasesByIds([testCase], project)
  await expect(deleteLocators([locator.id], project)).resolves.toEqual({ count: 1 })
})

it('hides a test that has run, keeps its result, and then lets its module go', async () => {
  await finishedRun()
  await deleteTestCasesByIds([testCase], project)
  expect(await listTestCases(project)).toEqual([])
  expect(await client.testRunTestCase.findMany({ select: { testCaseId: true, result: true } })).toEqual([
    { testCaseId: testCase, result: 'PASSED' },
  ])

  await deleteModules([locator.locatorGroup!.moduleId], project)
  expect(await client.module.count({ where: { id: locator.locatorGroup!.moduleId, archivedAt: null } })).toBe(0)
  expect(await client.testRunTestCase.findFirst({ select: { testSuiteId: true } })).toEqual({ testSuiteId: suite })
})

it('deletes a finished run with its files, but not one that is still going', async () => {
  await finishedRun({ status: 'RUNNING' })
  await expect(deleteTestRunsByIds(['run'], project)).rejects.toThrow('hasn’t finished')
  await client.testRun.update({ where: { id: 'run' }, data: { status: 'COMPLETED' } })
  await deleteTestRunsByIds(['run'], project)
  expect(await client.testRun.count()).toBe(0)
  expect(await client.runtimeCapsule.count()).toBe(0)
})

it('frees the name of a run that was refused before it started', async () => {
  await finishedRun()
  expect(await isTestRunNameTaken('Nightly', project)).toBe(true)
  await client.testRun.update({ where: { id: 'run' }, data: refusedAtStart })
  expect(await isTestRunNameTaken('Nightly', project)).toBe(false)
})
