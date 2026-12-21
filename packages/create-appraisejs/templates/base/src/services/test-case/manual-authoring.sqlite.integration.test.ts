import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PrismaClient, StepIcon, StepParameterType } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'

const owner = vi.hoisted(() => ({ client: null as PrismaClient | null }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy(
    {},
    {
      get(_target, key) {
        if (!owner.client) throw new Error('Manual authoring fixture has no client')
        const value = Reflect.get(owner.client, key, owner.client)
        return typeof value === 'function' ? value.bind(owner.client) : value
      },
    },
  ),
}))

import { registerTargetProject } from '@/services/target-project/target-project-service'
import { createModule, deleteModules } from '@/services/module/module-service'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { createTestSuiteFromInput } from '@/services/test-suite/test-suite-service'
import { createLocatorGroup } from '@/services/locator-group/locator-group-service'
import {
  prepareManualResourceDeletion,
  prepareSharedResourceMutationInTransaction,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { createTestCaseFromInput, updateTestCaseFromInput } from './test-case-service'

const node = process.execPath
const root = process.cwd()
let directory = ''
let client: PrismaClient
let projectId = ''
let suiteId = ''
let caseId = ''
let headingLocatorId = ''

async function coverage() {
  return client.qualityJourneySharedResourceCoverage.findMany({
    where: { targetProjectId: projectId },
    orderBy: { kind: 'asc' },
  })
}

function caseInput(title = 'Home shows Welcome') {
  const definition = builtInStepDefinitions.find(
    item => item.identity.id === 'browser.navigation.navigate.to.environment.base.url',
  )!
  const assertion = builtInStepDefinitions.find(item => item.identity.id === 'browser.assertions.text')!
  return {
    title,
    description: 'Synthetic heading check',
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
      {
        gherkinStep: 'Then the Home heading should contain Welcome',
        label: 'Assert Welcome',
        icon: StepIcon.VALIDATION,
        parameters: [
          { name: 'target', value: headingLocatorId, type: StepParameterType.LOCATOR, order: 0 },
          { name: 'text', value: 'Welcome', type: StepParameterType.STRING, order: 1 },
        ],
        order: 1,
        invocation: {
          step: {
            id: assertion.identity.id,
            version: assertion.identity.version,
            definitionHash: computeStepReferenceHash(assertion),
          },
          inputs: { target: headingLocatorId, text: 'Welcome' },
        },
      },
    ],
  }
}

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), 'appraise-manual-proof-'))
  const url = `file:${path.join(directory, 'qa.db')}`
  execFileSync(node, [path.join(root, 'scripts/migrate-compatible.mjs')], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
    timeout: 60_000,
  })
  execFileSync(node, ['--import', 'tsx', path.join(root, 'scripts/sync-step-definitions.ts')], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
    timeout: 60_000,
  })
  client = new PrismaClient({ datasources: { db: { url } } })
  owner.client = client
  // Registration must create the project marker. The fixture itself never inserts one.
  const project = await registerTargetProject({ path: root, displayName: 'Manual authoring proof' }, client)
  projectId = project.id
  const pagesModule = await createModule({ name: 'Public pages', parentId: ROOT_MODULE_UUID }, projectId)
  const suite = await createTestSuiteFromInput({ name: 'Home smoke', moduleId: pagesModule.id }, projectId)
  suiteId = suite.id
  const group = await createLocatorGroup({ name: 'Home page', moduleId: pagesModule.id, route: '/' }, projectId)
  const locatorId = randomUUID()
  headingLocatorId = locatorId
  await client.$transaction(async tx => {
    await prepareSharedResourceMutationInTransaction(tx, projectId, {
      existing: [],
      newRoots: [{ kind: 'LOCATOR', resourceId: locatorId }],
      deleted: [],
    })
    await tx.locator.create({
      data: { id: locatorId, name: 'Home heading', value: 'h1', locatorGroupId: group.id, targetProjectId: projectId },
    })
  })
}, 90_000)

afterAll(async () => {
  owner.client = null
  await client?.$disconnect()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

describe.sequential('manual authoring proof on real SQLite', () => {
  it('creates and edits a case in an app registered project without upgrading UNKNOWN coverage', async () => {
    const before = await coverage()
    expect(await client.manualAuthoringOrigin.findUnique({ where: { projectId } })).toMatchObject({ projectId })
    const created = await createTestCaseFromInput(caseInput(), projectId)
    caseId = created.id
    expect(created.id).toBeTruthy()
    expect(
      (
        await client.testCase.findUniqueOrThrow({
          where: { id: created.id },
          include: { TestSuite: true, steps: true },
        })
      ).TestSuite.map(row => row.id),
    ).toEqual([suiteId])
    expect((await coverage()).map(row => row.state)).toEqual(before.map(row => row.state))
    expect((await coverage()).find(row => row.kind === 'TEST_SUITE')!.epoch).toBeGreaterThan(
      before.find(row => row.kind === 'TEST_SUITE')!.epoch,
    )
    const saved = await client.testCase.findUniqueOrThrow({ where: { id: created.id } })
    const edited = await updateTestCaseFromInput(
      caseInput('Home shows Welcome again'),
      created.id,
      projectId,
      saved.updatedAt.toISOString(),
    )
    expect(edited.title).toBe('Home shows Welcome again')
  })

  it('rolls back a rejected relationship and keeps the case and epochs unchanged', async () => {
    const before = await coverage()
    const count = await client.testCase.count({ where: { targetProjectId: projectId } })
    await expect(
      createTestCaseFromInput({ ...caseInput('Invalid suite'), testSuiteIds: [randomUUID()] }, projectId),
    ).rejects.toThrow()
    expect(await client.testCase.count({ where: { targetProjectId: projectId } })).toBe(count)
    expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
  })

  it('refuses an invocation that names a nonexistent locator', async () => {
    const before = await coverage()
    const count = await client.testCase.count({ where: { targetProjectId: projectId } })
    const input = caseInput('Missing heading')
    input.steps[1].invocation.inputs.target = randomUUID()
    await expect(createTestCaseFromInput(input, projectId)).rejects.toThrow()
    expect(await client.testCase.count({ where: { targetProjectId: projectId } })).toBe(count)
    expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
  })

  it('refuses schema drift and succeeds after restoring the reviewed schema', async () => {
    const before = await coverage()
    await client.$executeRawUnsafe('CREATE TABLE qa_unreviewed_extension (id TEXT PRIMARY KEY)')
    try {
      await expect(createTestCaseFromInput(caseInput('Schema drift'), projectId)).rejects.toThrow()
      expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
    } finally {
      await client.$executeRawUnsafe('DROP TABLE qa_unreviewed_extension')
    }
  })

  it('rolls back guard and coverage writes when the final case insert fails', async () => {
    const before = await coverage()
    const guard = await client.qualityJourneySharedResourceGuard.findUniqueOrThrow({
      where: {
        targetProjectId_kind_resourceId: { targetProjectId: projectId, kind: 'TEST_SUITE', resourceId: suiteId },
      },
    })
    // Throw only after Prisma has actually inserted the nested case. A test
    // trigger would change the pinned schema and refuse the save too early.
    const count = await client.testCase.count()
    owner.client = client.$extends({
      query: {
        testCase: {
          async create({ args, query }) {
            await query(args)
            throw new Error('qa-late-failure')
          },
        },
      },
    }) as unknown as PrismaClient
    try {
      await expect(createTestCaseFromInput(caseInput('Late failure'), projectId)).rejects.toThrow('qa-late-failure')
      expect(await client.testCase.count()).toBe(count)
      expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
      expect(
        (
          await client.qualityJourneySharedResourceGuard.findUniqueOrThrow({
            where: {
              targetProjectId_kind_resourceId: { targetProjectId: projectId, kind: 'TEST_SUITE', resourceId: suiteId },
            },
          })
        ).epoch,
      ).toBe(guard.epoch)
    } finally {
      owner.client = client
    }
  })

  it('refuses an old edit version and leaves the saved title and epochs intact', async () => {
    const before = await coverage()
    const oldVersion = new Date('2000-01-01T00:00:00.000Z').toISOString()
    await expect(updateTestCaseFromInput(caseInput('Stale edit'), caseId, projectId, oldVersion)).rejects.toThrow()
    expect((await client.testCase.findUniqueOrThrow({ where: { id: caseId } })).title).toBe('Home shows Welcome again')
    expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
  })

  it('requires an exact edit version when project coverage remains UNKNOWN', async () => {
    const before = await coverage()
    await expect(updateTestCaseFromInput(caseInput('Unversioned edit'), caseId, projectId)).rejects.toThrow()
    expect((await client.testCase.findUniqueOrThrow({ where: { id: caseId } })).title).toBe('Home shows Welcome again')
    expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
  })

  it('lets only one concurrent edit use a saved version', async () => {
    const saved = await client.testCase.findUniqueOrThrow({ where: { id: caseId } })
    const priorEpoch = (await coverage()).find(row => row.kind === 'TEST_CASE')!.epoch
    const attempts = await Promise.allSettled([
      updateTestCaseFromInput(caseInput('Concurrent first'), caseId, projectId, saved.updatedAt.toISOString()),
      updateTestCaseFromInput(caseInput('Concurrent second'), caseId, projectId, saved.updatedAt.toISOString()),
    ])
    expect((await coverage()).find(row => row.kind === 'TEST_CASE')!.epoch).toBe(priorEpoch + 1)
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter(result => result.status === 'rejected')).toHaveLength(1)
    expect(['Concurrent first', 'Concurrent second']).toContain(
      (await client.testCase.findUniqueOrThrow({ where: { id: caseId } })).title,
    )
  })

  it('refuses a foreign project scope without changing the saved case', async () => {
    const before = await client.testCase.findUniqueOrThrow({ where: { id: caseId } })
    await expect(updateTestCaseFromInput(caseInput('Foreign write'), caseId, randomUUID())).rejects.toThrow()
    expect((await client.testCase.findUniqueOrThrow({ where: { id: caseId } })).title).toBe(before.title)
  })

  it('blocks deletion of the module holding a case whose invocation references a locator', async () => {
    const suite = await client.testSuite.findUniqueOrThrow({ where: { id: suiteId } })
    const before = await coverage()
    await expect(deleteModules([suite.moduleId], projectId, true)).rejects.toMatchObject({ statusCode: 409 })
    expect(await coverage()).toEqual(before)
    expect(await client.locator.findUnique({ where: { id: headingLocatorId } })).not.toBeNull()
  })

  it.each(['Journey', 'collaboration'])(
    'revokes the origin on %s creation and restores it only on transaction rollback',
    async kind => {
      const root = await createModule({ name: 'Protected by ' + kind, parentId: ROOT_MODULE_UUID }, projectId)
      const key = { kind: 'MODULE' as const, resourceId: root.id }
      const before = await coverage()
      await expect(
        client.$transaction(async tx => {
          if (kind === 'Journey') {
            await tx.qualityJourney.create({
              data: {
                id: randomUUID(),
                targetProjectId: projectId,
                rootIdempotencyKey: randomUUID(),
                rootRequestHash: 'a'.repeat(64),
                activeCycleId: randomUUID(),
                stateHash: 'a'.repeat(64),
              },
            })
          } else {
            await tx.collaborationBinding.create({
              data: {
                targetProjectId: projectId,
                portableProjectId: randomUUID(),
                repositoryRoot: directory,
                trackedBranch: 'main',
              },
            })
          }
          expect(await tx.manualAuthoringOrigin.findUnique({ where: { projectId } })).toBeNull()
          await expect(
            prepareManualResourceDeletion(tx, projectId, { existing: [key], newRoots: [], deleted: [key] }, 'MODULE', [
              root.id,
            ]),
          ).rejects.toMatchObject({ statusCode: 409 })
          throw new Error('rollback-revocation')
        }),
      ).rejects.toThrow('rollback-revocation')
      expect(await coverage()).toEqual(before)
      expect(await client.manualAuthoringOrigin.findUnique({ where: { projectId } })).not.toBeNull()
    },
  )

  it('refuses an origin revoked by the resource ownership trigger', async () => {
    const root = await createModule({ name: 'Imported project root', parentId: ROOT_MODULE_UUID }, projectId)
    await client.projectResourceOwnership.create({
      data: {
        entityType: 'QA',
        entityId: randomUUID(),
        scope: 'project',
        targetProjectId: projectId,
        origin: 'synthetic',
        contentHash: 'a'.repeat(64),
      },
    })
    const before = await coverage()
    await expect(createTestCaseFromInput(caseInput('No origin'), projectId)).rejects.toThrow()
    await expect(deleteModules([root.id], projectId, true)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.module.findUnique({ where: { id: root.id } })).not.toBeNull()
    expect((await coverage()).map(row => row.epoch)).toEqual(before.map(row => row.epoch))
    expect(await client.manualAuthoringOrigin.findUnique({ where: { projectId } })).toBeNull()
  })
})
