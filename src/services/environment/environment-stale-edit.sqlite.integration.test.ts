import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

const fixture = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.client
  },
}))

import { updateEnvironment } from './environment-service'

it('rejects an older edit after a name-only save and preserves the newer row', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'env-stale-'))
  try {
    const path = join(dir, 'test.db')
    await copyMigratedTestDatabase(path)
    const db = (fixture.client = new PrismaClient({ datasources: { db: { url: 'file:' + path } } }))
    await createTargetProjectFixture(db, {
      id: 'project-a',
      displayName: 'QA project',
      canonicalIdentity: 'path:' + join(dir, 'project-a'),
      canonicalPath: join(dir, 'project-a'),
      kind: 'LOCAL_WORKSPACE',
      fingerprint: 'qa-project',
    })
    const original = await db.environment.create({
      data: { id: 'env-a', name: 'Local', baseUrl: 'https://example.test/', targetProjectId: 'project-a' },
    })
    const versionInBothTabs = original.scopeVersion
    const saved = await updateEnvironment(
      original.id,
      { name: 'Local from tab B', baseUrl: original.baseUrl },
      'project-a',
      versionInBothTabs,
    )
    expect(saved.scopeVersion).toBe(versionInBothTabs + 1)
    await expect(
      updateEnvironment(
        original.id,
        { name: 'Local from tab A', baseUrl: original.baseUrl },
        'project-a',
        versionInBothTabs,
      ),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await db.environment.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      name: 'Local from tab B',
      scopeVersion: versionInBothTabs + 1,
    })
  } finally {
    await fixture.client?.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
})
