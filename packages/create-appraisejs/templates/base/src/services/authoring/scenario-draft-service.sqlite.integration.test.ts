import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { getScenarioDraft, persistScenarioDraft } from './scenario-draft-service'

it('isolates saves and replays on fresh persisted scopes with the same suite names', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-scenario-draft-'))
  const database = join(directory, 'authoring.db')
  await copyMigratedTestDatabase(database)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database + '?connection_limit=1' } } })
  try {
    const scopes = []
    for (const name of ['First', 'Second']) {
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        displayName: name,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'draft-fixture:' + name,
        fingerprint: name,
      })
      // The isolated fixture reserves canonical roots through their normal guard.
      const moduleId = randomUUID()
      const suite = await client.$transaction(async tx => {
        const { reserveSharedResourceInsert } =
          await import('@/services/coordinator/quality-journey-shared-resource-guard-service')
        await reserveSharedResourceInsert(tx, project.id, { kind: 'MODULE', resourceId: moduleId })
        await tx.module.create({ data: { id: moduleId, name: 'Catalog', targetProjectId: project.id } })
        const suiteId = randomUUID()
        await reserveSharedResourceInsert(tx, project.id, { kind: 'TEST_SUITE', resourceId: suiteId })
        return tx.testSuite.create({ data: { id: suiteId, name: 'Smoke', moduleId, targetProjectId: project.id } })
      })
      scopes.push({ projectId: project.id, moduleId, suiteId: suite.id })
    }
    const [first, second] = scopes
    const content = { title: 'Review receipt', description: 'Expected receipt state' }
    const create = {
      kind: 'create',
      projectId: first.projectId,
      moduleId: first.moduleId,
      requestId: randomUUID(),
      suite: { kind: 'existing', id: first.suiteId },
      content,
    } as const
    await expect(
      persistScenarioDraft({ ...create, suite: { kind: 'existing', id: second.suiteId } }, client),
    ).rejects.toMatchObject({ statusCode: 400 })
    const [saved, duplicate] = await Promise.all([
      persistScenarioDraft(create, client),
      persistScenarioDraft(create, client),
    ])
    expect(duplicate).toEqual(saved)
    await expect(
      persistScenarioDraft({ ...create, content: { ...content, title: 'Different receipt' } }, client),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await getScenarioDraft(second.projectId, saved.id, client)).toBeNull()

    const update = {
      kind: 'update',
      projectId: first.projectId,
      draftId: saved.id,
      version: 1,
      content: { ...content, title: 'Changed receipt' },
    } as const
    await expect(persistScenarioDraft({ ...update, projectId: second.projectId }, client)).rejects.toMatchObject({
      statusCode: 404,
    })
    await expect(persistScenarioDraft(update, client)).resolves.toMatchObject({ id: saved.id, version: 2 })
    await expect(persistScenarioDraft(update, client)).resolves.toMatchObject({ id: saved.id, version: 2 })
    await expect(persistScenarioDraft({ ...update, content }, client)).rejects.toMatchObject({ statusCode: 409 })
    expect((await getScenarioDraft(first.projectId, saved.id, client))?.suiteId).toBe(first.suiteId)

    const inline = { ...create, requestId: randomUUID(), suite: { kind: 'new', name: 'New draft suite' } } as const
    const newDraft = await persistScenarioDraft(inline, client)
    await expect(persistScenarioDraft(inline, client)).resolves.toEqual(newDraft)
    expect(await client.testSuite.count({ where: { targetProjectId: first.projectId, name: 'New draft suite' } })).toBe(
      1,
    )
    expect(await client.authoringScenarioDraft.count()).toBe(2)
    expect(await client.testCase.count()).toBe(0)
    expect(await client.testRun.count()).toBe(0)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    const coverage = await client.qualityJourneySharedResourceCoverage.findMany()
    expect(coverage.length).toBeGreaterThan(0)
    expect(coverage.every(row => row.state === 'UNKNOWN')).toBe(true)
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
