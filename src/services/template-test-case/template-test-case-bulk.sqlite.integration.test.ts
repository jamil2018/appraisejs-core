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

import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'
import { StepDefinitionRegistryService } from '@/services/step-definition/step-definition-registry-service'
import { createTemplateTestCase, updateTemplateTestCase, deleteTemplateTestCases } from './template-test-case-service'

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

it('requires local active locator inputs and parameter defaults before writing a template', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-template-locators-'))
  const database = join(directory, 'template.db')
  await copyMigratedTestDatabase(database)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  owner.client = client
  try {
    const [a, b] = await Promise.all(
      ['A', 'B'].map(name =>
        createTargetProjectFixture(client, {
          id: randomUUID(),
          displayName: name,
          kind: 'LOCAL_WORKSPACE',
          canonicalIdentity: randomUUID(),
          fingerprint: randomUUID(),
        }),
      ),
    )
    const make = (targetProjectId: string, archivedAt: Date | null = null) =>
      client.locator.create({ data: { name: randomUUID(), value: 'h1', targetProjectId, archivedAt } })
    const local = await make(a.id),
      foreign = await make(b.id),
      archived = await make(a.id, new Date())
    const def = builtInStepDefinitions.find(x => x.identity.id === 'browser.assertions.text')!
    await new StepDefinitionRegistryService(client).registerBuiltIn(def, 'fixture')
    const input = (target: string, parameter: string) => ({
      title: 'Heading',
      steps: [
        {
          order: 0,
          label: 'Assert text',
          icon: 'VALIDATION' as const,
          gherkinStep: 'Then the heading contains Welcome',
          invocation: {
            step: { id: def.identity.id, version: def.identity.version, definitionHash: computeStepReferenceHash(def) },
            inputs: { target, text: 'Welcome' },
          },
          parameters: [{ name: 'target', order: 0, type: 'LOCATOR' as const, value: parameter }],
        },
      ],
    })
    const created = await createTemplateTestCase(input(local.id, local.id), a.id)
    const snapshot = () => client.templateTestCase.findMany({ include: { steps: { include: { parameters: true } } } })
    const before = await snapshot()
    for (const invalid of [foreign.id, archived.id, randomUUID()]) {
      for (const value of [input(local.id, invalid), input(invalid, local.id)]) {
        await expect(createTemplateTestCase(value, a.id)).rejects.toMatchObject({ statusCode: 400 })
        await expect(updateTemplateTestCase(created.id, value, a.id)).rejects.toMatchObject({ statusCode: 400 })
        expect(await snapshot()).toEqual(before)
      }
    }
  } finally {
    owner.client = null
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)
