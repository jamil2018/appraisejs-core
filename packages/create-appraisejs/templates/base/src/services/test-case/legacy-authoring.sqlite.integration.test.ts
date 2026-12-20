import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PrismaClient, StepIcon } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const owner = vi.hoisted(() => ({ client: null as PrismaClient | null }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy(
    {},
    {
      get(_target, key) {
        if (!owner.client) throw new Error('Legacy authoring fixture has no client')
        const value = Reflect.get(owner.client, key, owner.client)
        return typeof value === 'function' ? value.bind(owner.client) : value
      },
    },
  ),
}))

import { registerTargetProject } from '@/services/target-project/target-project-service'
import { createModule, updateModule } from '@/services/module/module-service'
import { createTestSuiteFromInput, updateTestSuiteFromInput } from '@/services/test-suite/test-suite-service'
import { createLocatorGroup, updateLocatorGroup } from '@/services/locator-group/locator-group-service'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'
import { createTestCaseFromInput, updateTestCaseFromInput } from './test-case-service'

const root = process.cwd()
let directory = ''
let client: PrismaClient
let otherId = ''
let projectId = ''
let moduleId = ''
let childId = ''
let suiteId = ''
let groupId = ''

async function epochs() {
  return client.qualityJourneySharedResourceCoverage.findMany({
    where: { targetProjectId: projectId },
    orderBy: { kind: 'asc' },
  })
}

async function guardedState() {
  return {
    coverage: (await epochs()).map(row => [row.kind, row.epoch, row.state]),
    guards: (
      await client.qualityJourneySharedResourceGuard.findMany({
        where: { targetProjectId: projectId },
        orderBy: [{ kind: 'asc' }, { resourceId: 'asc' }],
      })
    ).map(row => [row.kind, row.resourceId, row.epoch]),
  }
}

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), 'appraise-legacy-authoring-'))
  const url = `file:${path.join(directory, 'qa.db')}`
  const migrate = () =>
    execFileSync(process.execPath, [path.join(root, 'scripts/migrate-compatible.mjs')], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
      timeout: 90_000,
    })
  migrate()
  client = new PrismaClient({ datasources: { db: { url } } })
  owner.client = client
  const project = await registerTargetProject({ path: directory, displayName: 'Existing local project' }, client)
  projectId = project.id
  moduleId = (await createModule({ name: 'Public pages', parentId: ROOT_MODULE_UUID }, projectId)).id
  childId = (await createModule({ name: 'Catalog', parentId: moduleId }, projectId)).id
  suiteId = (await createTestSuiteFromInput({ name: 'Home smoke', moduleId: childId }, projectId)).id
  groupId = (await createLocatorGroup({ name: 'Home page', moduleId: childId, route: '/' }, projectId)).id

  const otherPath = mkdtempSync(path.join(directory, 'unrelated-'))
  otherId = (await registerTargetProject({ path: otherPath, displayName: 'Other local project' }, client)).id
  await client.qualityJourney.create({
    data: {
      id: randomUUID(),
      targetProjectId: otherId,
      rootIdempotencyKey: randomUUID(),
      rootRequestHash: 'b'.repeat(64),
      activeCycleId: randomUUID(),
      stateHash: 'b'.repeat(64),
    },
  })
  await client.collaborationBinding.create({
    data: {
      targetProjectId: otherId,
      portableProjectId: randomUUID(),
      repositoryRoot: otherPath,
      trackedBranch: 'main',
    },
  })
  const env = await client.environment.create({
    data: { name: 'Other', baseUrl: 'http://localhost:41011', targetProjectId: otherId },
  })
  await client.testRun.create({ data: { name: 'Other queued run', targetProjectId: otherId, environmentId: env.id } })

  // Reconstruct the preupgrade database. Its 126 committed migrations and
  // authored project rows remain, while the unshipped origin migration is gone.
  for (const trigger of ['manual_origin_journey', 'manual_origin_collaboration', 'manual_origin_import'])
    await client.$executeRawUnsafe(`DROP TRIGGER "${trigger}"`)
  await client.$executeRawUnsafe('DROP TABLE "ManualAuthoringBatchOffset"')
  await client.$executeRawUnsafe('DROP TABLE "ManualAuthoringOrigin"')
  await client.$executeRawUnsafe(
    "DELETE FROM _prisma_migrations WHERE migration_name='20261220090000_manual_authoring_origin'",
  )
  expect(await client.$queryRawUnsafe<{ n: bigint }[]>('SELECT count(*) AS n FROM _prisma_migrations')).toEqual([
    { n: BigInt(126) },
  ])
  await client.$disconnect()
  migrate()
  execFileSync(process.execPath, ['--import', 'tsx', path.join(root, 'scripts/sync-step-definitions.ts')], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
    timeout: 90_000,
  })
  client = new PrismaClient({ datasources: { db: { url } } })
  owner.client = client
}, 150_000)

afterAll(async () => {
  owner.client = null
  await client?.$disconnect()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

describe.sequential('legacy local authoring upgrade on real SQLite', () => {
  it('keeps the other project with a Journey and collaboration ineligible on upgrade', async () => {
    expect(await client.manualAuthoringOrigin.findUnique({ where: { projectId: otherId } })).toBeNull()
    expect(await client.testRun.count({ where: { targetProjectId: otherId, status: 'QUEUED' } })).toBe(1)
  })

  it('issues upgrade eligibility only for the reviewed pristine project', async () => {
    expect(await client.manualAuthoringOrigin.findUnique({ where: { projectId } })).toMatchObject({ projectId })
    expect((await epochs()).map(row => row.state)).toEqual(Array(5).fill('UNKNOWN'))
    expect(await client.manualAuthoringBatchOffset.count({ where: { projectId } })).toBe(0)
  })

  it('persists module, suite and group edits and reconciles a multi-guard epoch', async () => {
    const old = await guardedState()
    const existingModule = await client.module.findUniqueOrThrow({ where: { id: moduleId } })
    await updateModule(
      moduleId,
      { name: 'Public content', parentId: ROOT_MODULE_UUID },
      projectId,
      existingModule.updatedAt.toISOString(),
    )
    expect((await client.module.findUniqueOrThrow({ where: { id: moduleId } })).name).toBe('Public content')
    const afterModule = await guardedState()
    expect(
      afterModule.guards.filter(([kind, , epoch], i) => epoch !== old.guards[i]?.[2] && kind === 'MODULE').length,
    ).toBeGreaterThan(0)
    expect(
      (await client.manualAuthoringBatchOffset.findMany({ where: { projectId } })).some(row => row.extra > 0),
    ).toBe(true)

    const suite = await client.testSuite.findUniqueOrThrow({ where: { id: suiteId } })
    await updateTestSuiteFromInput(
      { name: 'Home smoke updated', moduleId: childId },
      suiteId,
      projectId,
      suite.updatedAt.toISOString(),
    )
    expect((await client.testSuite.findUniqueOrThrow({ where: { id: suiteId } })).name).toBe('Home smoke updated')

    const group = await client.locatorGroup.findUniqueOrThrow({ where: { id: groupId } })
    await updateLocatorGroup(
      groupId,
      { name: 'Home page', moduleId: childId, route: '/new' },
      projectId,
      group.updatedAt.toISOString(),
    )
    expect((await client.locatorGroup.findUniqueOrThrow({ where: { id: groupId } })).route).toBe('/new')
    expect((await epochs()).every(row => row.state === 'UNKNOWN')).toBe(true)
  })

  it('saves a manual case into the upgraded existing suite', async () => {
    const definition = builtInStepDefinitions.find(
      item => item.identity.id === 'browser.navigation.navigate.to.environment.base.url',
    )!
    const input = {
      title: 'Home opens',
      description: 'Disposable existing project check',
      testSuiteIds: [suiteId],
      tagIds: [],
      flowBlocks: [],
      steps: [
        {
          gherkinStep: 'When I navigate to the environment base URL',
          label: 'Open home',
          icon: StepIcon.NAVIGATION,
          parameters: [],
          order: 0,
          invocation: {
            step: {
              id: definition.identity.id,
              version: definition.identity.version,
              definitionHash: computeStepReferenceHash(definition),
            },
            inputs: {},
          },
        },
      ],
    }
    const created = await createTestCaseFromInput(input, projectId)
    expect(
      (
        await client.testCase.findUniqueOrThrow({ where: { id: created.id }, include: { TestSuite: true } })
      ).TestSuite.map(row => row.id),
    ).toEqual([suiteId])
    const other = await createTestSuiteFromInput({ name: 'Regression', moduleId: childId }, projectId)
    const original = await client.testCase.findUniqueOrThrow({ where: { id: created.id } })
    const prior = await client.testSuite.findUniqueOrThrow({ where: { id: suiteId } })
    await updateTestCaseFromInput(
      { ...input, testSuiteIds: [other.id] },
      created.id,
      projectId,
      original.updatedAt.toISOString(),
      [suiteId],
    )
    const moved = await client.testCase.findUniqueOrThrow({ where: { id: created.id }, include: { TestSuite: true } })
    expect(moved.TestSuite.map(suite => suite.id)).toEqual([other.id])
    expect((await client.testSuite.findUniqueOrThrow({ where: { id: suiteId } })).updatedAt.getTime()).toBeGreaterThan(
      prior.updatedAt.getTime(),
    )
    const before = await guardedState()
    await expect(
      updateTestCaseFromInput(input, created.id, projectId, moved.updatedAt.toISOString(), [suiteId]),
    ).rejects.toThrow('Suite membership changed')
    expect(await guardedState()).toEqual(before)
    await updateTestCaseFromInput(input, created.id, projectId, moved.updatedAt.toISOString(), [other.id])
    expect(
      (
        await client.testCase.findUniqueOrThrow({ where: { id: created.id }, include: { TestSuite: true } })
      ).TestSuite.map(suite => suite.id),
    ).toEqual([suiteId])
  })

  it('rejects an open case editor after a suite-side change leaves the case timestamp unchanged', async () => {
    const saved = await client.testCase.findFirstOrThrow({ where: { targetProjectId: projectId } })
    const suite = await client.testSuite.findUniqueOrThrow({ where: { id: suiteId } })
    await updateTestSuiteFromInput(
      { name: suite.name, moduleId: childId, testCases: [] },
      suite.id,
      projectId,
      suite.updatedAt.toISOString(),
    )
    const current = await client.testCase.findUniqueOrThrow({ where: { id: saved.id }, include: { TestSuite: true } })
    expect(current.updatedAt).toEqual(saved.updatedAt)
    expect(current.TestSuite).toHaveLength(0)
    const before = await guardedState()
    const definition = builtInStepDefinitions.find(
      item => item.identity.id === 'browser.navigation.navigate.to.environment.base.url',
    )!
    await expect(
      updateTestCaseFromInput(
        {
          title: saved.title,
          description: 'stale',
          testSuiteIds: [suiteId],
          tagIds: [],
          flowBlocks: [],
          steps: [
            {
              gherkinStep: 'When I navigate to the environment base URL',
              label: 'Open home',
              icon: StepIcon.NAVIGATION,
              parameters: [],
              order: 0,
              invocation: {
                step: {
                  id: definition.identity.id,
                  version: definition.identity.version,
                  definitionHash: computeStepReferenceHash(definition),
                },
                inputs: {},
              },
            },
          ],
        },
        saved.id,
        projectId,
        saved.updatedAt.toISOString(),
        [suiteId],
      ),
    ).rejects.toThrow('Suite membership changed')
    expect(await guardedState()).toEqual(before)
  })

  it('refuses stale versions and leaves guarded state unchanged', async () => {
    const before = await guardedState()
    await expect(
      updateModule(moduleId, { name: 'Stale name' }, projectId, '2000-01-01T00:00:00.000Z'),
    ).rejects.toThrow()
    expect(await guardedState()).toEqual(before)
  })

  it('refuses schema drift without changing existing resources or guard epochs', async () => {
    const before = await guardedState()
    await client.$executeRawUnsafe('CREATE TABLE qa_unreviewed_extension (id TEXT PRIMARY KEY)')
    try {
      const current = await client.module.findUniqueOrThrow({ where: { id: moduleId } })
      await expect(
        updateModule(moduleId, { name: 'Drifted name' }, projectId, current.updatedAt.toISOString()),
      ).rejects.toThrow()
      expect(await guardedState()).toEqual(before)
    } finally {
      await client.$executeRawUnsafe('DROP TABLE qa_unreviewed_extension')
    }
  })

  it('refuses a corrupted batch offset and rolls back the requested edit', async () => {
    const offset = await client.manualAuthoringBatchOffset.findUniqueOrThrow({
      where: { projectId_kind: { projectId, kind: 'MODULE' } },
    })
    const before = await guardedState()
    const current = await client.module.findUniqueOrThrow({ where: { id: moduleId } })
    await client.manualAuthoringBatchOffset.update({
      where: { projectId_kind: { projectId, kind: 'MODULE' } },
      data: { extra: offset.extra + 1 },
    })
    try {
      await expect(
        updateModule(moduleId, { name: 'Bad offset' }, projectId, current.updatedAt.toISOString()),
      ).rejects.toThrow()
      expect((await client.module.findUniqueOrThrow({ where: { id: moduleId } })).name).toBe('Public content')
      expect(await guardedState()).toEqual(before)
    } finally {
      await client.manualAuthoringBatchOffset.update({
        where: { projectId_kind: { projectId, kind: 'MODULE' } },
        data: { extra: offset.extra },
      })
    }
  })

  it('refuses a retained guard instead of treating it as a live editable root', async () => {
    const retainedId = randomUUID()
    const before = await guardedState()
    const current = await client.module.findUniqueOrThrow({ where: { id: moduleId } })
    await client.qualityJourneySharedResourceGuard.create({
      data: {
        targetProjectId: projectId,
        kind: 'MODULE',
        resourceId: retainedId,
        epoch: 0,
        coverageState: 'COMPLETE_V1',
        coverageDigest: 'a'.repeat(64),
        resourceState: 'DELETED',
        deletedAt: new Date(),
      },
    })
    await expect(
      updateModule(moduleId, { name: 'Retained guard' }, projectId, current.updatedAt.toISOString()),
    ).rejects.toThrow()
    expect((await client.module.findUniqueOrThrow({ where: { id: moduleId } })).name).toBe('Public content')
    expect((await guardedState()).coverage).toEqual(before.coverage)
  })

  it('revokes eligibility on protected Journey history', async () => {
    await client.qualityJourney.create({
      data: {
        id: randomUUID(),
        targetProjectId: projectId,
        rootIdempotencyKey: randomUUID(),
        rootRequestHash: 'a'.repeat(64),
        activeCycleId: randomUUID(),
        stateHash: 'a'.repeat(64),
      },
    })
    expect(await client.manualAuthoringOrigin.findUnique({ where: { projectId } })).toBeNull()
    const before = await guardedState()
    const current = await client.module.findUniqueOrThrow({ where: { id: moduleId } })
    await expect(
      updateModule(moduleId, { name: 'After Journey' }, projectId, current.updatedAt.toISOString()),
    ).rejects.toThrow()
    expect(await guardedState()).toEqual(before)
  })
})
