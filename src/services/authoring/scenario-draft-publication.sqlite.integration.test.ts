import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { reserveSharedResourceInsert } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { deleteTargetProject } from '@/services/target-project/target-project-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'
import {
  getScenarioDraft,
  persistScenarioDraft,
  publishManualScenarioDraft,
  reviewManualScenarioDraft,
} from './scenario-draft-service'

it('publishes only the current reviewed saved draft through one guarded manual case and replays exactly once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-manual-publication-'))
  const database = join(directory, 'authoring.db')
  await copyMigratedTestDatabase(database)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database + '?connection_limit=1' } } })
  try {
    const project = await createTargetProjectFixture(client, {
      id: randomUUID(),
      displayName: 'Manual publication',
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'manual-publication-fixture',
      fingerprint: randomUUID(),
    })
    const other = await createTargetProjectFixture(client, {
      id: randomUUID(),
      displayName: 'Other publication',
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'other-publication-fixture',
      fingerprint: randomUUID(),
    })
    const moduleId = randomUUID()
    const suiteId = randomUUID()
    await client.$transaction(async tx => {
      await reserveSharedResourceInsert(tx, project.id, { kind: 'MODULE', resourceId: moduleId })
      await tx.module.create({ data: { id: moduleId, name: 'Catalog', targetProjectId: project.id } })
      await reserveSharedResourceInsert(tx, project.id, { kind: 'TEST_SUITE', resourceId: suiteId })
      await tx.testSuite.create({ data: { id: suiteId, name: 'Smoke', moduleId, targetProjectId: project.id } })
    })
    await ensureBuiltInStepDefinitionReadiness(client)
    const definition = builtInStepDefinitions.find(step => step.identity.id.endsWith('assert.page.title'))!
    const content = {
      title: 'Receipt page title',
      description: 'Saved review content',
      tagIds: [],
      flowBlocks: [],
      steps: [
        {
          nodeId: 'assertion',
          order: 0,
          gherkinStep: 'Then the receipt page title is shown',
          label: 'Receipt page title',
          icon: 'VALIDATION' as const,
          parameters: [],
          invocation: {
            step: {
              id: definition.identity.id,
              version: definition.identity.version,
              definitionHash: computeStepReferenceHash(definition),
            },
            inputs: { expected: 'Receipt' },
          },
        },
      ],
    }
    const saved = await persistScenarioDraft(
      {
        kind: 'create',
        projectId: project.id,
        requestId: randomUUID(),
        suite: { kind: 'existing', id: suiteId },
        content,
      },
      client,
    )
    await expect(reviewManualScenarioDraft(other.id, saved.id, client)).rejects.toMatchObject({ statusCode: 404 })
    const firstReview = await reviewManualScenarioDraft(project.id, saved.id, client)
    const updated = await persistScenarioDraft(
      {
        kind: 'update',
        projectId: project.id,
        draftId: saved.id,
        version: saved.version,
        content: { ...content, description: 'Revised before publication' },
      },
      client,
    )
    const staleRequest = { ...firstReview.selection, reviewHash: firstReview.reviewHash, requestId: randomUUID() }
    await expect(publishManualScenarioDraft(staleRequest, client)).rejects.toMatchObject({ statusCode: 409 })
    expect(await client.testCase.count({ where: { targetProjectId: project.id } })).toBe(0)
    const review = await reviewManualScenarioDraft(project.id, saved.id, client)
    expect(review.selection.draftVersion).toBe(updated.version)
    const request = { ...review.selection, reviewHash: review.reviewHash, requestId: randomUUID() }
    await expect(publishManualScenarioDraft({ ...request, projectId: other.id }, client)).rejects.toMatchObject({
      statusCode: 409,
    })
    await expect(publishManualScenarioDraft({ ...request, suiteId: randomUUID() }, client)).rejects.toMatchObject({
      statusCode: 409,
    })
    const published = await publishManualScenarioDraft(request, client)
    expect(await publishManualScenarioDraft(request, client)).toEqual(published)
    await expect(publishManualScenarioDraft({ ...request, requestId: randomUUID() }, client)).rejects.toMatchObject({
      statusCode: 409,
    })
    await expect(
      persistScenarioDraft(
        { kind: 'update', projectId: project.id, draftId: saved.id, version: updated.version, content },
        client,
      ),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect((await getScenarioDraft(project.id, saved.id, client))?.publication).toEqual({
      version: updated.version,
      caseId: published.caseId,
    })
    const caseRow = await client.testCase.findUnique({
      where: { id: published.caseId },
      include: { TestSuite: true, steps: true },
    })
    expect(caseRow).toMatchObject({
      title: content.title,
      description: 'Revised before publication',
      targetProjectId: project.id,
    })
    expect(caseRow?.TestSuite.map(suite => suite.id)).toEqual([suiteId])
    expect(caseRow?.steps).toHaveLength(1)
    expect(await client.testCase.count({ where: { targetProjectId: project.id } })).toBe(1)
    expect(await client.authoringScenarioPublication.count({ where: { targetProjectId: project.id } })).toBe(1)
    expect(await client.scenarioDraftPublicationReceiptV2.count()).toBe(0)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    expect(await client.testRun.count()).toBe(0)
    await client.testCase.update({ where: { id: published.caseId }, data: { archivedAt: new Date() } })
    expect((await getScenarioDraft(project.id, saved.id, client))?.publication).toEqual({
      version: updated.version,
      caseId: null,
    })
    await expect(
      client.authoringScenarioPublication.delete({
        where: {
          targetProjectId_draftId: {
            targetProjectId: project.id,
            draftId: saved.id,
          },
        },
      }),
    ).rejects.toThrow()
    const waiting = await persistScenarioDraft(
      {
        kind: 'create',
        projectId: project.id,
        requestId: randomUUID(),
        suite: { kind: 'existing', id: suiteId },
        content,
      },
      client,
    )
    await client.testSuite.update({ where: { id: suiteId }, data: { archivedAt: new Date() } })
    await expect(reviewManualScenarioDraft(project.id, waiting.id, client)).rejects.toMatchObject({ statusCode: 409 })
    await expect(deleteTargetProject(project.id, client)).resolves.toMatchObject({ id: project.id })
    expect(await client.authoringScenarioPublication.count({ where: { targetProjectId: project.id } })).toBe(0)
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
