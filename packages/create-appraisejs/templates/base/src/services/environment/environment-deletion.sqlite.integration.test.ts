import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { it, vi, expect } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { deleteEnvironments } from './environment-service'
const fixture = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.client
  },
}))
it('rolls back a mixed environment selection and deletes owned duplicates once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'env-delete-'))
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
    for (const extra of ['missing', 'second']) {
      await expect(deleteEnvironments(['first', 'first', extra], 'first')).rejects.toMatchObject({ statusCode: 409 })
      expect(await db.environment.count({ where: { id: { in: ['first', 'second'] } } })).toBe(2)
    }
    await deleteEnvironments(['first', 'first'], 'first')
    expect(await db.environment.findUnique({ where: { id: 'first' } })).toBeNull()
    expect(await db.environment.findUnique({ where: { id: 'second' } })).toBeTruthy()
  } finally {
    await fixture.client?.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
})
