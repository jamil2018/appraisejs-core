import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const owner = vi.hoisted(() => ({ client: null as PrismaClient | null }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy(
    {},
    {
      get(_target, key) {
        if (!owner.client) throw new Error('Manual deletion fixture has no client')
        const value = Reflect.get(owner.client, key, owner.client)
        return typeof value === 'function' ? value.bind(owner.client) : value
      },
    },
  ),
}))

import { registerTargetProject } from '@/services/target-project/target-project-service'
import { createModule, deleteModules, updateModule } from '@/services/module/module-service'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { createTestSuiteFromInput, deleteTestSuitesByIds } from '@/services/test-suite/test-suite-service'
import { createLocatorGroup, deleteLocatorGroups } from '@/services/locator-group/locator-group-service'
import { deleteLocators } from '@/services/locator/locator-service'
import {
  buildCaseDeletionReview,
  decideConversationCaseDeletion,
} from '@/services/conversation/conversation-case-deletion-service'
import { decideConversationCaseDeletionAction } from '@/actions/conversation/case-deletion-review-actions'
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: projectId }) }))
import { resolveReviewedTestCaseDeletionInTransaction, deleteTestCasesByIds } from './test-case-service'
import {
  prepareManualResourceDeletion,
  prepareSharedResourceMutationInTransaction,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'

let directory = ''
let client: PrismaClient
let projectId = ''
let deletedModuleId = ''
const root = process.cwd()

async function coverage() {
  return client.qualityJourneySharedResourceCoverage.findMany({
    where: { targetProjectId: projectId },
    orderBy: { kind: 'asc' },
  })
}
async function guard(kind: string, resourceId: string) {
  return client.qualityJourneySharedResourceGuard.findUniqueOrThrow({
    where: {
      targetProjectId_kind_resourceId: { targetProjectId: projectId, kind: kind as never, resourceId },
    },
  })
}

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), 'appraise-manual-deletion-'))
  const url = `file:${path.join(directory, 'fresh.db')}`
  execFileSync(process.execPath, [path.join(root, 'scripts/migrate-compatible.mjs')], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
    timeout: 60_000,
  })
  client = new PrismaClient({ datasources: { db: { url } } })
  owner.client = client
  projectId = (await registerTargetProject({ path: root, displayName: 'Manual deletion fixture' }, client)).id
}, 90_000)

afterAll(async () => {
  owner.client = null
  await client?.$disconnect()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

describe.sequential('manual deletion proof on exclusive migrated SQLite', () => {
  it('removes an eligible unused subtree once for overlapping IDs while retaining tombstones and UNKNOWN coverage', async () => {
    const parent = await createModule({ name: 'Disposable parent', parentId: ROOT_MODULE_UUID }, projectId)
    const child = await createModule({ name: 'Disposable child', parentId: parent.id }, projectId)
    const survivor = await createModule({ name: 'Survivor', parentId: ROOT_MODULE_UUID }, projectId)
    const before = await coverage()
    await expect(deleteModules([parent.id], projectId)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.module.count({ where: { id: { in: [parent.id, child.id] } } })).toBe(2)
    await deleteModules([child.id, parent.id, child.id], projectId, true)
    deletedModuleId = parent.id
    expect(await client.module.count({ where: { id: { in: [parent.id, child.id] } } })).toBe(0)
    expect(await client.module.findUnique({ where: { id: survivor.id } })).not.toBeNull()
    for (const id of [parent.id, child.id]) {
      expect(await guard('MODULE', id)).toMatchObject({ resourceState: 'DELETED', coverageState: 'COMPLETE_V1' })
    }
    expect((await coverage()).map(row => row.state)).toEqual(before.map(row => row.state))
    await expect(
      updateModule(
        survivor.id,
        { name: 'Survivor edited', parentId: ROOT_MODULE_UUID },
        projectId,
        survivor.updatedAt.toISOString(),
      ),
    ).resolves.toMatchObject({ name: 'Survivor edited' })
    await deleteModules([survivor.id], projectId, true)
    expect(await guard('MODULE', survivor.id)).toMatchObject({ resourceState: 'DELETED' })
    expect((await coverage()).every(row => row.state === 'UNKNOWN')).toBe(true)
  }, 30_000)

  it('refuses a fresh insert that tries to reuse a tombstoned module identity', async () => {
    const before = await guard('MODULE', deletedModuleId)
    await expect(
      client.$transaction(async tx => {
        await prepareSharedResourceMutationInTransaction(tx, projectId, {
          existing: [],
          newRoots: [{ kind: 'MODULE', resourceId: deletedModuleId }],
          deleted: [],
        })
        await tx.module.create({ data: { id: deletedModuleId, name: 'Forbidden reuse', targetProjectId: projectId } })
      }),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.module.findUnique({ where: { id: deletedModuleId } })).toBeNull()
    expect(await guard('MODULE', deletedModuleId)).toEqual(before)
    await expect(
      updateModule(deletedModuleId, { name: 'Cannot edit tombstone', parentId: ROOT_MODULE_UUID }, projectId),
    ).rejects.toMatchObject({ statusCode: 404 })
  }, 30_000)

  it('deletes only eligible local suite, group and locator identities while keeping retained guards', async () => {
    const fixtureModule = await createModule({ name: 'Other disposable module', parentId: ROOT_MODULE_UUID }, projectId)
    const suite = await createTestSuiteFromInput({ name: 'Unused suite', moduleId: fixtureModule.id }, projectId)
    const group = await createLocatorGroup({ name: 'Unused group', moduleId: fixtureModule.id, route: '/' }, projectId)
    const locatorId = randomUUID()
    await client.$transaction(async tx => {
      await prepareSharedResourceMutationInTransaction(tx, projectId, {
        existing: [],
        newRoots: [{ kind: 'LOCATOR', resourceId: locatorId }],
        deleted: [],
      })
      await tx.locator.create({
        data: {
          id: locatorId,
          name: 'Unused locator',
          value: 'h1',
          locatorGroupId: group.id,
          targetProjectId: projectId,
        },
      })
    })
    await expect(deleteTestSuitesByIds([suite.id], projectId)).rejects.toMatchObject({ statusCode: 409 })
    await deleteTestSuitesByIds([suite.id], projectId, true)
    await deleteLocators([locatorId], projectId, true)
    await deleteLocatorGroups([group.id], projectId, true)
    expect(await client.testSuite.findUnique({ where: { id: suite.id } })).toBeNull()
    expect(await client.locator.findUnique({ where: { id: locatorId } })).toBeNull()
    expect(await client.locatorGroup.findUnique({ where: { id: group.id } })).toBeNull()
    for (const [kind, id] of [
      ['TEST_SUITE', suite.id],
      ['LOCATOR_GROUP', group.id],
      ['LOCATOR', locatorId],
    ])
      expect(await guard(kind, id)).toMatchObject({ resourceState: 'DELETED' })
    expect((await coverage()).every(row => row.state === 'UNKNOWN')).toBe(true)
  }, 30_000)

  it('deletes an unused local case through its own manual proof and retains its identity', async () => {
    const id = randomUUID()
    await client.$transaction(async tx => {
      await prepareSharedResourceMutationInTransaction(tx, projectId, {
        existing: [],
        newRoots: [{ kind: 'TEST_CASE', resourceId: id }],
        deleted: [],
      })
      await tx.testCase.create({
        data: { id, title: 'Unused disposable case', description: '', targetProjectId: projectId },
      })
    })
    await expect(deleteTestCasesByIds([id], projectId)).rejects.toMatchObject({ statusCode: 409 })
    await deleteTestCasesByIds([id], projectId, true)
    expect(await client.testCase.findUnique({ where: { id } })).toBeNull()
    expect(await guard('TEST_CASE', id)).toMatchObject({ resourceState: 'DELETED' })
    expect((await coverage()).every(row => row.state === 'UNKNOWN')).toBe(true)
  }, 30_000)

  it('limits the local Chat proof to a pending human Delete and rolls back protected history', async () => {
    const id = randomUUID()
    const title = 'Reviewed local case'
    await client.$transaction(async tx => {
      await prepareSharedResourceMutationInTransaction(tx, projectId, {
        existing: [],
        newRoots: [{ kind: 'TEST_CASE', resourceId: id }],
        deleted: [],
      })
      await tx.testCase.create({ data: { id, title, description: '', targetProjectId: projectId } })
    })
    const scope = { targetProjectId: projectId, conversationId: randomUUID(), messageId: randomUUID() }
    const cases = await client.$transaction(tx =>
      resolveReviewedTestCaseDeletionInTransaction(tx, { targetProjectId: projectId, exactTitles: [title] }),
    )
    const review = buildCaseDeletionReview(scope, cases)
    const raw = JSON.stringify(review)
    await client.projectConversation.create({
      data: {
        id: scope.conversationId,
        targetProjectId: projectId,
        title: 'Local decision',
        messages: {
          create: {
            id: scope.messageId,
            ordinal: 1,
            role: 'APPRAISE',
            turnId: randomUUID(),
            content: 'review',
            caseDeletionReviewJson: raw,
          },
        },
      },
    })
    const decision = {
      conversationId: scope.conversationId,
      messageId: scope.messageId,
      reviewHash: review.hash,
      decision: 'DELETE' as const,
    }
    await expect(
      decideConversationCaseDeletion({ ...decision, targetProjectId: projectId }, client),
    ).rejects.toMatchObject({ statusCode: 409 })
    const action = { ...decision, projectId }
    const decide = decideConversationCaseDeletionAction
    expect(await decide({ ...action, projectId: randomUUID() })).toMatchObject({ success: false })
    expect(await decide({ ...action, origin: 'human-chat-review' })).toMatchObject({ success: false })
    const history = await client.review.create({
      data: { testCaseId: id, reviewerId: randomUUID(), status: 'PENDING' },
    })
    expect(await decide(action)).toMatchObject({ success: false, error: expect.stringContaining('history') })
    expect(await client.projectConversationMessage.findUniqueOrThrow({ where: { id: scope.messageId } })).toMatchObject(
      { caseDeletionReviewJson: raw },
    )
    expect(await client.testCase.findUnique({ where: { id } })).toBeTruthy()
    await client.review.delete({ where: { id: history.id } })
    expect(await decide(action)).toMatchObject({ success: true })
    expect(await client.testCase.findUnique({ where: { id } })).toBeNull()
    const deleted = await guard('TEST_CASE', id)
    expect(deleted.resourceState).toBe('DELETED')
    expect(await decide(action)).toMatchObject({ success: true })
    expect(await decide({ ...action, decision: 'KEEP' })).toMatchObject({ success: false })
    expect(await guard('TEST_CASE', id)).toEqual(deleted)
    expect((await coverage()).every(row => row.state === 'UNKNOWN')).toBe(true)
  }, 30000)

  it('refuses a suite held by a guided draft and preserves its row', async () => {
    const fixtureModule = await createModule({ name: 'Draft module', parentId: ROOT_MODULE_UUID }, projectId)
    const suite = await createTestSuiteFromInput({ name: 'Draft suite', moduleId: fixtureModule.id }, projectId)
    await client.authoringScenarioDraft.create({
      data: {
        targetProjectId: projectId,
        suiteId: suite.id,
        requestId: randomUUID(),
        createHash: 'fixture',
        contentJson: JSON.stringify({ title: 'Draft', description: '', steps: [], flowBlocks: [], tagIds: [] }),
      },
    })
    const before = await client.testSuite.findUniqueOrThrow({ where: { id: suite.id } })
    await expect(deleteTestSuitesByIds([suite.id], projectId, true)).rejects.toMatchObject({ statusCode: 409 })
    await expect(deleteModules([fixtureModule.id], projectId, true)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.testSuite.findUniqueOrThrow({ where: { id: suite.id } })).toEqual(before)
    expect(await client.module.findUnique({ where: { id: fixtureModule.id } })).not.toBeNull()
    expect(await guard('TEST_SUITE', suite.id)).toMatchObject({ resourceState: 'LIVE' })
  }, 30_000)

  it('refuses a locator referenced by a case step and preserves its row', async () => {
    const fixtureModule = await createModule({ name: 'Reference module', parentId: ROOT_MODULE_UUID }, projectId)
    const group = await createLocatorGroup(
      { name: 'Reference group', moduleId: fixtureModule.id, route: '/' },
      projectId,
    )
    const locatorId = randomUUID(),
      caseId = randomUUID()
    await client.$transaction(async tx => {
      await prepareSharedResourceMutationInTransaction(tx, projectId, {
        existing: [],
        newRoots: [
          { kind: 'LOCATOR', resourceId: locatorId },
          { kind: 'TEST_CASE', resourceId: caseId },
        ],
        deleted: [],
      })
      await tx.locator.create({
        data: {
          id: locatorId,
          name: 'Used locator',
          value: 'h1',
          locatorGroupId: group.id,
          targetProjectId: projectId,
        },
      })
      await tx.testCase.create({
        data: {
          id: caseId,
          title: 'Uses locator',
          description: '',
          targetProjectId: projectId,
          steps: {
            create: {
              order: 0,
              gherkinStep: 'Given',
              label: 'Reference',
              icon: 'VALIDATION',
              invocationJson: '{}',
              parameters: { create: { name: 'target', value: locatorId, type: 'LOCATOR', order: 0, locatorId } },
            },
          },
        },
      })
    })
    const before = await client.locator.findUniqueOrThrow({ where: { id: locatorId } })
    await expect(deleteLocators([locatorId], projectId, true)).rejects.toMatchObject({ statusCode: 409 })
    await expect(deleteModules([fixtureModule.id], projectId, true)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.locator.findUniqueOrThrow({ where: { id: locatorId } })).toEqual(before)
    expect(await client.module.findUnique({ where: { id: fixtureModule.id } })).not.toBeNull()
    expect(await guard('LOCATOR', locatorId)).toMatchObject({ resourceState: 'LIVE' })
  }, 30_000)

  it('refuses missing manual origin without changing rows or coverage', async () => {
    const other = randomUUID()
    await client.targetProject.create({
      data: {
        id: other,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `path:${directory}`,
        canonicalPath: directory,
        displayName: 'No origin',
        fingerprint: 'no-origin',
      },
    })
    const id = randomUUID()
    await client.module.create({ data: { id, name: 'Unproven', targetProjectId: other } })
    const before = await client.module.findUniqueOrThrow({ where: { id } })
    await expect(deleteModules([id], other, true)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.module.findUniqueOrThrow({ where: { id } })).toEqual(before)
  }, 30_000)

  it('refuses a remote project even with an unused module', async () => {
    const other = randomUUID(),
      id = randomUUID()
    await client.targetProject.create({
      data: {
        id: other,
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: `origin:https://remote-${other}.invalid`,
        normalizedRemoteOrigin: `https://remote-${other}.invalid`,
        displayName: 'Remote fixture',
        fingerprint: 'remote',
      },
    })
    await client.module.create({ data: { id, name: 'Remote unused', targetProjectId: other } })
    await expect(deleteModules([id], other, true)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.module.findUnique({ where: { id } })).not.toBeNull()
  }, 30_000)

  it('rolls back prepared guard and coverage writes when the physical delete fails', async () => {
    const disposable = await createModule({ name: 'Rollback module', parentId: ROOT_MODULE_UUID }, projectId)
    const beforeGuard = await guard('MODULE', disposable.id)
    const beforeCoverage = await coverage()
    const injected = new Error('Controlled delete failure')
    const faultClient = new Proxy(client, {
      get(target, key) {
        if (key !== '$transaction') return Reflect.get(target, key, target)
        return (callback: (tx: unknown) => Promise<unknown>) =>
          target.$transaction(tx =>
            callback(
              new Proxy(tx, {
                get(transaction, property) {
                  if (property !== 'module') return Reflect.get(transaction, property, transaction)
                  return new Proxy(transaction.module, {
                    get(delegate, method) {
                      if (method === 'deleteMany')
                        return async () => {
                          throw injected
                        }
                      return Reflect.get(delegate, method, delegate)
                    },
                  })
                },
              }) as never,
            ),
          )
      },
    })
    owner.client = faultClient as PrismaClient
    try {
      await expect(deleteModules([disposable.id], projectId, true)).rejects.toBe(injected)
    } finally {
      owner.client = client
    }
    expect(await client.module.findUnique({ where: { id: disposable.id } })).not.toBeNull()
    expect(await guard('MODULE', disposable.id)).toEqual(beforeGuard)
    expect(await coverage()).toEqual(beforeCoverage)
  }, 30_000)

  it('refuses a prepared deletion without physical removal and rolls its preparation back', async () => {
    const disposable = await createModule({ name: 'Unremoved module', parentId: ROOT_MODULE_UUID }, projectId)
    const beforeGuard = await guard('MODULE', disposable.id)
    const beforeCoverage = await coverage()
    const key = { kind: 'MODULE' as const, resourceId: disposable.id }
    await expect(
      client.$transaction(async tx => {
        const finish = await prepareManualResourceDeletion(
          tx,
          projectId,
          {
            existing: [key],
            newRoots: [],
            deleted: [key],
          },
          'MODULE',
          [disposable.id],
        )
        await finish()
      }),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.module.findUnique({ where: { id: disposable.id } })).not.toBeNull()
    expect(await guard('MODULE', disposable.id)).toEqual(beforeGuard)
    expect(await coverage()).toEqual(beforeCoverage)
  }, 30_000)

  it('refuses a stale MODULE coverage counter before deleting and rolls the counter back', async () => {
    const disposable = await createModule({ name: 'Stale counter module', parentId: ROOT_MODULE_UUID }, projectId)
    const beforeModule = await client.module.findUniqueOrThrow({ where: { id: disposable.id } })
    const beforeGuard = await guard('MODULE', disposable.id)
    const beforeCoverage = await coverage()
    const key = { kind: 'MODULE' as const, resourceId: disposable.id }
    let physicalDeleteReached = false
    await expect(
      client.$transaction(async tx => {
        await tx.qualityJourneySharedResourceCoverage.update({
          where: {
            targetProjectId_kind_protocolVersion: {
              targetProjectId: projectId,
              kind: 'MODULE',
              protocolVersion: 1,
            },
          },
          data: { epoch: { increment: 1 } },
        })
        await prepareManualResourceDeletion(
          tx,
          projectId,
          {
            existing: [key],
            newRoots: [],
            deleted: [key],
          },
          'MODULE',
          [disposable.id],
        )
        physicalDeleteReached = true
        await tx.module.delete({ where: { id: disposable.id } })
      }),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(physicalDeleteReached).toBe(false)
    expect(await client.module.findUniqueOrThrow({ where: { id: disposable.id } })).toEqual(beforeModule)
    expect(await guard('MODULE', disposable.id)).toEqual(beforeGuard)
    expect(await coverage()).toEqual(beforeCoverage)
  }, 30_000)
})
