import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'

const targetProjectId = 'project-store'
let workspace: string
let client: PrismaClient
let service: typeof import('./test-run-service')

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'locked-suite-run-'))
  const file = join(workspace, 'test.db')
  await copyMigratedTestDatabase(file)
  vi.stubEnv('DATABASE_URL', `file:${file}?connection_limit=1`)
  vi.resetModules()
  client = (await import('@/config/db-config')).default
  service = await import('./test-run-service')
  const { ensureBuiltInStepDefinitionReadiness } = await import('@/services/step-definition/built-in-readiness-service')
  await ensureBuiltInStepDefinitionReadiness(client)
  await createTargetProjectFixture(client, {
    id: targetProjectId,
    displayName: 'Store',
    canonicalIdentity: 'url:http://127.0.0.1:1',
    fingerprint: 'store',
    kind: 'LOCAL_WORKSPACE',
  })
  await client.environment.create({
    data: { id: 'staging', name: 'Staging', baseUrl: 'http://127.0.0.1:1', targetProjectId },
  })
  await client.module.create({ data: { id: 'module', name: 'Store', targetProjectId } })
  const { createQualityJourney } = await import('@/services/coordinator/quality-journey-service')
  await createQualityJourney({ targetProjectId, idempotencyKey: 'journey', requirement: { objective: 'Browse.' } })
  // A Journey saves its suites and scenarios without identifier tags, and they are locked from then on.
  const goto = builtInStepDefinitions.find(item => item.identity.id === 'browser.navigation.goto')!
  const step = { id: goto.identity.id, version: '1', definitionHash: computeStepReferenceHash(goto) }
  await client.testSuite.create({ data: { id: 'suite', name: 'Browse', targetProjectId, moduleId: 'module' } })
  for (const id of ['home', 'cart'])
    await client.testCase.create({
      data: {
        id,
        title: id,
        description: '',
        targetProjectId,
        TestSuite: { connect: { id: 'suite' } },
        steps: {
          create: {
            order: 1,
            label: 'Open',
            gherkinStep: 'Given the user opens the page',
            icon: 'NAVIGATION',
            invocationJson: JSON.stringify({ step, inputs: { url: '/' } }),
          },
        },
      },
    })
}, 60_000)

afterAll(async () => {
  await client.$disconnect()
  vi.unstubAllEnvs()
  await rm(workspace, { recursive: true, force: true })
})

it('lists and runs suites a Journey has locked without changing them', async () => {
  const readSaved = () =>
    client.testSuite.findMany({ include: { tags: true, testCases: { include: { tags: true, steps: true } } } })
  const before = await readSaved()

  const [suite] = await service.listTestSuiteTestCases(targetProjectId)
  expect(suite?.testCases.map(item => item.id).sort()).toEqual(['cart', 'home'])

  const run = async (name: string, selection: { runAll: boolean; testCaseIds: string[] }) => {
    const { id } = await service.createTestRunFromValidatedValue(
      {
        name,
        environmentId: 'staging',
        tags: [],
        testSuites: [{ testSuiteId: 'suite', ...selection }],
        browserEngine: 'CHROMIUM',
        testWorkersCount: 1,
      },
      targetProjectId,
    )
    const rows = await client.testRunTestCase.findMany({ where: { testRunId: id } })
    return rows.map(row => `${row.testSuiteId}/${row.testCaseId}`).sort()
  }
  expect(await run('Whole suite', { runAll: true, testCaseIds: [] })).toEqual(['suite/cart', 'suite/home'])
  expect(await run('One scenario', { runAll: false, testCaseIds: ['home'] })).toEqual(['suite/home'])
  await expect(run('Nothing left', { runAll: false, testCaseIds: ['gone'] })).rejects.toMatchObject({ statusCode: 400 })

  expect(await readSaved()).toEqual(before)
})
