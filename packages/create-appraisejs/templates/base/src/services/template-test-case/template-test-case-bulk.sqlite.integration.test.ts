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
        if (!owner.client) throw new Error('Template bulk fixture has no isolated client')
        const value = Reflect.get(owner.client, key, owner.client)
        return typeof value === 'function' ? value.bind(owner.client) : value
      },
    },
  ),
}))

import { deleteTemplateTestCases } from './template-test-case-service'

it('refuses mixed, foreign, missing, archived and managed scopes before any child deletion; deduplicates an exact owned batch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-template-bulk-'))
  const database = join(directory, 'template.db')
  await copyMigratedTestDatabase(database)
  const client = new PrismaClient({ datasources: { db: { url: `file:${database}?connection_limit=1` } } })
  owner.client = client
  try {
    const [projectA, projectB] = await Promise.all(
      ['A', 'B'].map(name =>
        createTargetProjectFixture(client, {
          id: randomUUID(),
          displayName: `Template bulk ${name}`,
          kind: 'LOCAL_WORKSPACE',
          canonicalIdentity: `template-bulk:${randomUUID()}`,
          fingerprint: `template-bulk-${name}`,
        }),
      ),
    )
    const create = (name: string, targetProjectId: string, extra = {}) =>
      client.templateTestCase.create({
        data: {
          name,
          targetProjectId,
          ...extra,
          steps: {
            create: {
              order: 0,
              gherkinStep: 'Given fixture',
              icon: 'MOUSE',
              label: 'Fixture',
              invocationJson: '{}',
              parameters: { create: { name: 'payload', defaultValue: 'retained', type: 'STRING', order: 0 } },
            },
          },
        },
        include: { steps: { include: { parameters: true } } },
      })
    const owned = await create('Owned', projectA.id)
    const foreign = await create('Foreign', projectB.id)
    const archived = await create('Archived', projectA.id, { archivedAt: new Date('2026-01-01T00:00:00Z') })
    const managed = await create('Managed', projectA.id, { collaborationManaged: true })
    const missing = randomUUID()
    const preserved = async (id: string) =>
      expect(
        await client.templateTestCase.findUnique({
          where: { id },
          include: { steps: { include: { parameters: true } } },
        }),
      ).toMatchObject({ steps: [{ parameters: [{ defaultValue: 'retained' }] }] })
    for (const ids of [
      [owned.id, owned.id, missing, foreign.id],
      [foreign.id],
      [missing],
      [archived.id],
      [managed.id],
    ]) {
      await expect(deleteTemplateTestCases(ids, projectA.id)).rejects.toMatchObject({ statusCode: 409 })
      await Promise.all([owned.id, foreign.id, archived.id, managed.id].map(preserved))
    }
    const second = await create('Second owned', projectA.id)
    await expect(deleteTemplateTestCases([owned.id, owned.id, second.id], projectA.id)).resolves.toBeUndefined()
    expect(await client.templateTestCase.count({ where: { id: { in: [owned.id, second.id] } } })).toBe(0)
    expect(
      await client.templateTestCaseStep.count({ where: { templateTestCaseId: { in: [owned.id, second.id] } } }),
    ).toBe(0)
    await Promise.all([foreign.id, archived.id, managed.id].map(preserved))
  } finally {
    owner.client = null
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
