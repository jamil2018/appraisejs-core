import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { it, vi, expect } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { deleteTestRunsByIds } from './test-run-service'
const fixture = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.client
  },
}))
it('keeps active, foreign and retained runs intact when mixed with disposable history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'run-delete-'))
  try {
    const path = join(dir, 'test.db')
    await copyMigratedTestDatabase(path)
    const db = (fixture.client = new PrismaClient({ datasources: { db: { url: 'file:' + path } } }))
    for (const id of ['first', 'second']) {
      const canonicalPath = join(dir, id)
      await createTargetProjectFixture(db, {
        id,
        displayName: id,
        canonicalIdentity: 'path:' + canonicalPath,
        canonicalPath,
        kind: 'LOCAL_WORKSPACE',
        fingerprint: id,
      })
      await db.environment.create({
        data: { id, name: 'Local', baseUrl: 'https://example.invalid/', targetProjectId: id },
      })
    }
    for (const id of ['eligible', 'active', 'protected', 'foreign']) {
      const project = id === 'foreign' ? 'second' : 'first'
      await db.testRun.create({
        data: {
          id,
          name: id,
          environmentId: project,
          targetProjectId: project,
          status: id === 'active' ? 'RUNNING' : 'COMPLETED',
        },
      })
    }
    await db.runtimeCapsule.create({
      data: {
        targetProjectId: 'first',
        testRunId: 'protected',
        validationHash: 'fixture',
        capsuleHash: 'fixture',
        manifestHash: 'fixture',
        manifestJson: '{}',
        storagePath: 'fixture',
      },
    })
    for (const [id, statusCode] of [
      ['active', 409],
      ['protected', 409],
      ['foreign', 404],
      ['missing', 404],
    ] as const) {
      await expect(deleteTestRunsByIds(['eligible', id], 'first')).rejects.toMatchObject({ statusCode })
      expect(await db.testRun.count({ where: { targetProjectId: { in: ['first', 'second'] } } })).toBe(4)
    }
    await deleteTestRunsByIds(['eligible', 'eligible'], 'first')
    expect(await db.testRun.findUnique({ where: { id: 'eligible' } })).toBeNull()
    expect(await db.runtimeCapsule.findUnique({ where: { testRunId: 'protected' } })).toBeTruthy()
    expect(await db.testRun.count({ where: { targetProjectId: { in: ['first', 'second'] } } })).toBe(3)
  } finally {
    await fixture.client?.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
})
