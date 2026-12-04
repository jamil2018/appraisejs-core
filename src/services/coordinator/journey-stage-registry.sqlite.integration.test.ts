import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import {
  listJourneyStageVersions,
  pinJourneyStage,
  previewJourneyStageForPublication,
  publishJourneyStage,
  readJourneyStagePins,
} from './journey-stage-registry'

it('publishes only a reviewed preview, replays concurrent requests and retains the exact version in its project', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-stage-registry-'))
  const db = join(directory, 'registry.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    for (const project of ['checkout', 'other']) {
      await createTargetProjectFixture(client, {
        id: project,
        displayName: project,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: project,
        fingerprint: project,
      })
      await client.qualityJourney.create({
        data: {
          id: 'j-' + project,
          targetProjectId: project,
          rootIdempotencyKey: 'fixture',
          rootRequestHash: 'fixture',
          activeCycleId: 'cycle',
          stateHash: 'fixture',
        },
      })
    }
    const definition = {
      title: 'Release review',
      insertionPoint: 'AFTER_RESULTS',
      behavior: { kind: 'EVIDENCE_REVIEW', input: 'RUN_EVIDENCE', output: 'FINDING' },
      presentation: { layout: 'SUMMARY' },
    }
    const fixture = 'RESULT_FAILED'
    const preview = previewJourneyStageForPublication(definition, fixture)
    const input = {
      targetProjectId: 'checkout',
      stageKey: 'release-review',
      expectedVersion: 0,
      definition,
      fixture,
      previewHash: preview.previewHash,
    }
    await expect(
      publishJourneyStage({ ...input, definition: { ...definition, title: 'Different' } }, client),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(publishJourneyStage({ ...input, fixture: 'RESULT_PASSED' }, client)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    expect(await listJourneyStageVersions('checkout', client)).toEqual([])
    const [first, retry] = await Promise.all([publishJourneyStage(input, client), publishJourneyStage(input, client)])
    expect(first).toEqual(retry)
    const pin = {
      targetProjectId: 'checkout',
      journeyId: 'j-checkout',
      stageVersionId: first.id,
      definitionHash: first.definitionHash,
    }
    await expect(
      pinJourneyStage({ ...pin, targetProjectId: 'other', journeyId: 'j-other' }, client),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(pinJourneyStage({ ...pin, journeyId: 'j-other' }, client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    for (const status of ['PAUSED', 'CLOSED']) {
      await client.qualityJourney.update({ where: { id: pin.journeyId }, data: { status } })
      await expect(pinJourneyStage(pin, client)).rejects.toMatchObject({ code: 'CONFLICT' })
    }
    await client.qualityJourney.update({ where: { id: pin.journeyId }, data: { status: 'ACTIVE' } })
    expect(await Promise.all([pinJourneyStage(pin, client), pinJourneyStage(pin, client)])).toEqual([first, first])
    const changed = { ...definition, title: 'Updated release review' }
    const secondInput = {
      ...input,
      expectedVersion: 1,
      definition: changed,
      previewHash: previewJourneyStageForPublication(changed, fixture).previewHash,
    }
    await expect(publishJourneyStage({ ...secondInput, expectedVersion: 0 }, client)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    const second = await publishJourneyStage(secondInput, client)
    expect(second.version).toBe(2)
    await expect(
      pinJourneyStage({ ...pin, stageVersionId: second.id, definitionHash: second.definitionHash }, client),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await readJourneyStagePins('checkout', 'j-checkout', client)).toEqual([first])
    expect(await readJourneyStagePins('other', 'j-checkout', client)).toEqual([])
    expect(await listJourneyStageVersions('other', client)).toEqual([])
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    const before = {
      ...definition,
      insertionPoint: 'BEFORE_EXECUTION',
      behavior: { ...definition.behavior, input: 'READINESS' },
    }
    const prepared = previewJourneyStageForPublication(before, 'READINESS_MISSING')
    const prerequisite = await publishJourneyStage(
      {
        ...input,
        stageKey: 'data-readiness',
        definition: before,
        fixture: prepared.fixture,
        previewHash: prepared.previewHash,
      },
      client,
    )
    await client.qualityJourneyExecutionConsent.create({
      data: {
        id: 'earlier-request',
        journeyId: pin.journeyId,
        targetProjectId: pin.targetProjectId,
        scopeJson: '{}',
        scopeHash: 'fixture',
        grantSource: 'USER',
        status: 'REQUESTED',
      },
    })
    await expect(
      pinJourneyStage({ ...pin, stageVersionId: prerequisite.id, definitionHash: prerequisite.definitionHash }, client),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(
      await client.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: 'earlier-request' } }),
    ).toMatchObject({ status: 'REQUESTED' })
    expect(await client.testRun.count()).toBe(0)
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
