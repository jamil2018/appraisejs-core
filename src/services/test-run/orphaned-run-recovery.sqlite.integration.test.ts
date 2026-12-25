import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { RuntimeCapsuleTestRunService } from './runtime-capsule-test-run-service'
import {
  interruptedRunFailure,
  recoverOrphanedCapsuleAttempt,
  recoverOrphanedCapsuleRuns,
} from './orphaned-run-recovery-service'

let directory: string
let client: PrismaClient

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-orphan-'))
  const database = path.join(directory, 'test.db')
  await copyMigratedTestDatabase(database)
  client = new PrismaClient({ datasources: { db: { url: `file:${database}` } } })
  await client.targetProject.create({
    data: {
      id: 'target',
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `path:${directory}`,
      canonicalPath: directory,
      displayName: 'Orphan fixture',
      fingerprint: 'orphan-fixture',
    },
  })
  await client.environment.create({
    data: { id: 'env', targetProjectId: 'target', name: 'Fixture', baseUrl: 'http://127.0.0.1' },
  })
  await client.testCase.create({ data: { id: 'case', title: 'Case', description: '', targetProjectId: 'target' } })
})

afterEach(async () => {
  await client.$disconnect()
  await rm(directory, { recursive: true, force: true })
})

async function seedRun(
  id: string,
  options: {
    status?: 'RUNNING' | 'CANCELLING'
    intent?: 'INDEPENDENT' | 'QUALITY_JOURNEY'
    ownedProcessGroupId?: number
    stale?: boolean
  } = {},
) {
  await client.testRun.create({
    data: {
      id,
      runId: `${id}-public`,
      targetProjectId: 'target',
      environmentId: 'env',
      name: id,
      status: options.status ?? 'RUNNING',
      intent: options.intent ?? 'INDEPENDENT',
      testCases: { create: [{ testCaseId: 'case', status: 'RUNNING' }] },
    },
  })
  await client.runtimeCapsule.create({
    data: {
      id: `${id}-capsule`,
      targetProjectId: 'target',
      testRunId: id,
      validationHash: id,
      capsuleHash: 'fixture',
      manifestHash: 'fixture',
      manifestJson: '{}',
      storagePath: path.join(directory, id),
      integrityState: 'ready',
    },
  })
  await client.runtimeCapsuleExecutionAttempt.create({
    data: {
      id: `${id}-attempt`,
      testRunId: id,
      capsuleId: `${id}-capsule`,
      receiptHash: 'fixture',
      preflightResultJson: '{}',
      preflightResultHash: 'fixture',
      preflightCheckedAt: new Date(),
      state: 'RUNNING',
      ownerToken: 'owner',
      ownedProcessGroupId: options.ownedProcessGroupId ?? null,
    },
  })
  // Rows left by a previous server process predate this one.
  if (options.stale ?? true)
    await client.$executeRaw`UPDATE "RuntimeCapsuleExecutionAttempt" SET "updatedAt" = ${new Date(0)} WHERE "id" = ${`${id}-attempt`}`
}

async function state(id: string) {
  const run = await client.testRun.findUniqueOrThrow({
    where: { id },
    include: { runtimeCapsuleExecutionAttempt: true, testCases: true },
  })
  return {
    status: run.status,
    result: run.result,
    attempt: run.runtimeCapsuleExecutionAttempt?.state,
    failure: run.runtimeCapsuleExecutionAttempt?.failure,
    cases: run.testCases.map(item => item.status),
  }
}

it('marks a run left running by a previous server process as interrupted on startup', async () => {
  await seedRun('left-running')
  await expect(recoverOrphanedCapsuleRuns(client)).resolves.toBe(1)
  expect(await state('left-running')).toEqual({
    status: 'COMPLETED',
    result: 'FAILED',
    attempt: 'INTERRUPTED',
    failure: interruptedRunFailure,
    cases: ['CANCELLED'],
  })
  await expect(recoverOrphanedCapsuleRuns(client)).resolves.toBe(0)
})

it('lets Cancel finish a run whose owning process is gone instead of leaving it cancelling', async () => {
  await seedRun('stuck-cancel', { status: 'CANCELLING' })
  await expect(new RuntimeCapsuleTestRunService(client).cancel('stuck-cancel')).resolves.toBe(true)
  expect(await state('stuck-cancel')).toMatchObject({
    status: 'CANCELLED',
    result: 'CANCELLED',
    attempt: 'INTERRUPTED',
  })
})

it('leaves a run alone while its recorded process group is still alive', async () => {
  if (process.platform === 'win32') return
  const holder = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
  try {
    await seedRun('still-alive', { ownedProcessGroupId: holder.pid })
    await expect(recoverOrphanedCapsuleAttempt(client, 'still-alive')).resolves.toBe(false)
    expect((await state('still-alive')).status).toBe('RUNNING')
  } finally {
    process.kill(-holder.pid!, 'SIGKILL')
  }
  await new Promise(resolve => holder.once('exit', resolve))
  await expect(recoverOrphanedCapsuleAttempt(client, 'still-alive')).resolves.toBe(true)
  expect((await state('still-alive')).attempt).toBe('INTERRUPTED')
})

it('does not touch a run started by this server process without a recorded process group', async () => {
  await seedRun('in-flight', { stale: false })
  await expect(recoverOrphanedCapsuleRuns(client)).resolves.toBe(0)
  expect((await state('in-flight')).attempt).toBe('RUNNING')
})

it('leaves Journey runs to their own ownership-lost handling', async () => {
  await seedRun('journey', { intent: 'QUALITY_JOURNEY' })
  await expect(recoverOrphanedCapsuleRuns(client)).resolves.toBe(0)
  await expect(recoverOrphanedCapsuleAttempt(client, 'journey')).resolves.toBe(false)
  expect((await state('journey')).attempt).toBe('RUNNING')
})
