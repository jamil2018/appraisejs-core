import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

const owner = vi.hoisted(() => ({ client: null as PrismaClient | null }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy(
    {},
    {
      get(_target, key) {
        if (!owner.client) throw new Error('Tag uniqueness fixture has no isolated client')
        const value = Reflect.get(owner.client, key, owner.client)
        return typeof value === 'function' ? value.bind(owner.client) : value
      },
    },
  ),
}))

import { createTag, updateTag } from './tag-service'

it('enforces normalized name and expression uniqueness on create and update within one project', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-tag-unique-'))
  const database = join(directory, 'tags.db')
  await copyMigratedTestDatabase(database)
  const client = new PrismaClient({ datasources: { db: { url: `file:${database}?connection_limit=1` } } })
  owner.client = client
  try {
    const [projectA, projectB] = await Promise.all(
      ['A', 'B'].map(name =>
        createTargetProjectFixture(client, {
          id: randomUUID(),
          displayName: `Tag uniqueness ${name}`,
          kind: 'LOCAL_WORKSPACE',
          canonicalIdentity: `tag-uniqueness:${randomUUID()}`,
          fingerprint: `tag-uniqueness-${randomUUID()}`,
        }),
      ),
    )
    // A previously saved tag retained whitespace that the registry collapses visually.
    const legacy = await client.tag.create({
      data: { name: ' Smoke ', tagExpression: ' @smoke ', targetProjectId: projectA.id },
    })
    await expect(createTag({ name: 'Smoke', tagExpression: '@other' }, projectA.id)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('tag name'),
    })
    await expect(createTag({ name: 'Other', tagExpression: '@smoke' }, projectA.id)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('tag expression'),
    })
    expect(await client.tag.count({ where: { targetProjectId: projectA.id } })).toBe(1)

    const created = await createTag({ name: ' New ', tagExpression: ' @new ' }, projectA.id)
    expect(created).toMatchObject({ name: 'New', tagExpression: '@new' })
    await expect(createTag({ name: 'Smoke', tagExpression: '@smoke' }, projectB.id)).resolves.toMatchObject({
      name: 'Smoke',
      tagExpression: '@smoke',
      targetProjectId: projectB.id,
    })

    await expect(
      updateTag(legacy.id, { name: ' Smoke ', tagExpression: ' @smoke ' }, projectA.id),
    ).resolves.toMatchObject({
      name: 'Smoke',
      tagExpression: '@smoke',
    })
    await expect(updateTag(created.id, { name: ' Smoke ', tagExpression: '@new' }, projectA.id)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('tag name'),
    })
    await expect(updateTag(created.id, { name: 'New', tagExpression: ' @smoke ' }, projectA.id)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('tag expression'),
    })
    await expect(updateTag(created.id, { name: 'New', tagExpression: '@new' }, projectB.id)).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(await client.tag.findUnique({ where: { id: created.id } })).toMatchObject({
      name: 'New',
      tagExpression: '@new',
      targetProjectId: projectA.id,
    })
  } finally {
    owner.client = null
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
