import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { editableKinds } from '@/lib/conversation/entity-command'
import { answerEntityLookup } from './workspace-record-search'

it('offers exact active scoped IDs, disambiguates names and excludes archived or foreign records and selector values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'appraise-entity-search-'))
  const file = path.join(dir, 'fixture.db')
  await copyMigratedTestDatabase(file)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + file } } })
  try {
    for (const id of ['local', 'other'])
      await createTargetProjectFixture(client, {
        id,
        displayName: id,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: id,
        fingerprint: id,
      })
    for (const [id, project, name] of [
      ['x', 'local', 'Pay now'],
      ['y', 'local', 'Pay now'],
      ['part', 'local', 'Pay now button'],
      ['old', 'local', 'Pay now'],
      ['foreign', 'other', 'Pay now'],
    ]) {
      await client.locator.create({
        data: {
          id,
          name,
          targetProjectId: project,
          value: 'secret-selector',
          archivedAt: id === 'old' ? new Date() : null,
        },
      })
    }
    const find = (match: 'contains' | 'id' | 'name', query: string) =>
      answerEntityLookup('local', { kind: 'LOCATOR', query, match }, client)
    const ambiguous = await find('name', 'Pay now')
    expect(ambiguous.records.map(r => r.title).sort()).toEqual(['Pay now (x)', 'Pay now (y)'])
    expect(ambiguous.content).toContain('Choose the exact record')
    expect(JSON.stringify(ambiguous)).not.toContain('secret-selector')
    expect((await find('contains', 'Pay')).records).toHaveLength(3)
    expect((await find('id', 'x')).records).toEqual([{ kind: 'LOCATOR', id: 'x', title: 'Pay now' }])
    for (const id of ['foreign', 'old', 'absent']) expect((await find('id', id)).records).toHaveLength(0)
    expect(await client.locator.count()).toBe(5)
    const common = { targetProjectId: 'local', name: 'Checkout' }
    await client.module.create({ data: { ...common, id: 'MODULE' } })
    await client.testSuite.create({ data: { ...common, id: 'TEST_SUITE', moduleId: 'MODULE' } })
    await client.templateTestCase.create({ data: { ...common, id: 'CASE_TEMPLATE' } })
    await client.locatorGroup.create({ data: { ...common, id: 'LOCATOR_GROUP', moduleId: 'MODULE' } })
    await client.locator.create({ data: { ...common, id: 'LOCATOR', value: '.checkout' } })
    await client.environment.create({ data: { ...common, id: 'ENVIRONMENT', baseUrl: 'http://localhost' } })
    await client.testCase.create({
      data: { targetProjectId: 'local', id: 'TEST_CASE', title: 'Checkout', description: 'Checkout' },
    })
    await client.tag.create({ data: { ...common, id: 'TAG', type: 'FILTER', tagExpression: '@checkout' } })
    await client.tag.create({
      data: { ...common, id: 'identifier', type: 'IDENTIFIER', tagExpression: '@checkout-id' },
    })
    for (const kind of editableKinds) {
      const actual = await answerEntityLookup('local', { kind, match: 'name', query: 'Checkout' }, client)
      expect(actual.records).toEqual([{ kind, id: kind, title: 'Checkout' }])
    }
  } finally {
    await client.$disconnect()
    await rm(dir, { force: true, recursive: true })
  }
}, 30000)
