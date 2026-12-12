import type { JourneyStageVersion, Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { qualityJourneyIdentifierSchema as id } from '@/lib/quality-journey/contracts'
import {
  journeyStageDefinitionSchema,
  journeyStageFixtureSchema,
  journeyStageDecision,
  previewJourneyStage,
} from '@/lib/quality-journey/stage-definition'
import { ServiceError } from '@/services/shared/errors'

import { assertQualityJourneyMutable } from './quality-journey-terminal'

const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const stageKey = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const publication = z
  .object({
    targetProjectId: id,
    stageKey,
    expectedVersion: z.number().int().min(0).max(2147483646),
    definition: journeyStageDefinitionSchema,
    fixture: journeyStageFixtureSchema,
    previewHash: hash,
  })
  .strict()
const selection = z.object({ targetProjectId: id, journeyId: id, stageVersionId: id, definitionHash: hash }).strict()

export function previewJourneyStageForPublication(rawDefinition: unknown, rawFixture: unknown) {
  const definition = journeyStageDefinitionSchema.parse(rawDefinition)
  const fixture = journeyStageFixtureSchema.parse(rawFixture)
  const output = previewJourneyStage(definition, fixture)
  const previewHash = hashCanonical({ schema: 'appraise.stage-preview/v1', definition, fixture, output })
  return { definition, fixture, output, previewHash, decision: journeyStageDecision(definition, output) }
}

export function readJourneyStageVersion(row: JourneyStageVersion) {
  const definition = journeyStageDefinitionSchema.parse(JSON.parse(row.definitionJson))
  if (hashCanonical(definition) !== row.definitionHash || definition.insertionPoint !== row.insertionPoint)
    throw new ServiceError('The stored stage differs from its published version.', 'CONFLICT')
  return { id: row.id, stageKey: row.stageKey, version: row.version, definitionHash: row.definitionHash, definition }
}

export async function publishJourneyStage(input: unknown, client: PrismaClient = prisma) {
  const { targetProjectId, stageKey, expectedVersion, definition, fixture, previewHash } = publication.parse(input)
  if (previewJourneyStageForPublication(definition, fixture).previewHash !== previewHash)
    throw new ServiceError('Preview the updated stage before publishing.', 'CONFLICT')
  const definitionHash = hashCanonical(definition)
  return client.$transaction(async tx => {
    const version = expectedVersion + 1
    const previous = await tx.journeyStageVersion.findFirst({
      where: { targetProjectId, stageKey },
      orderBy: { version: 'desc' },
    })
    if (previous?.version === version && previous.definitionHash === definitionHash)
      return readJourneyStageVersion(previous)
    if ((previous?.version ?? 0) !== expectedVersion)
      throw new ServiceError('A newer version exists. Review it before publishing.', 'CONFLICT')
    return readJourneyStageVersion(
      await tx.journeyStageVersion.create({
        data: {
          targetProjectId,
          stageKey,
          version,
          definitionHash,
          definitionJson: JSON.stringify(definition),
          insertionPoint: definition.insertionPoint,
        },
      }),
    )
  })
}

export async function listJourneyStageVersions(project: string, client: PrismaClient = prisma) {
  const rows = await client.journeyStageVersion.findMany({
    where: { targetProjectId: id.parse(project) },
    orderBy: [{ stageKey: 'asc' }, { version: 'desc' }],
  })
  return rows.map(readJourneyStageVersion)
}

export async function pinJourneyStage(input: unknown, client: PrismaClient = prisma) {
  return client.$transaction(tx => pinJourneyStageInTransaction(input, tx))
}

export async function pinJourneyStageInTransaction(input: unknown, tx: Prisma.TransactionClient) {
  const { targetProjectId, journeyId, stageVersionId, definitionHash } = selection.parse(input)
  const journey = await tx.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId },
    select: { stage: true, status: true, _count: { select: { executionConsents: true, executionCycles: true } } },
  })
  const row = await tx.journeyStageVersion.findFirst({ where: { id: stageVersionId, targetProjectId } })
  if (!journey || !row) throw new ServiceError('Choose a Journey and stage from this project.', 'NOT_FOUND')
  const version = readJourneyStageVersion(row)
  if (version.definitionHash !== definitionHash)
    throw new ServiceError('Review the exact stage version to attach it.', 'CONFLICT')
  const existing = await tx.journeyStagePin.findUnique({
    where: { journeyId_insertionPoint: { journeyId, insertionPoint: row.insertionPoint } },
  })
  if (existing?.stageVersionId === row.id) return version
  assertQualityJourneyMutable(journey)
  if (existing) throw new ServiceError('This Journey can no longer change that stage.', 'CONFLICT')
  if (
    row.insertionPoint === 'BEFORE_EXECUTION' &&
    (journey._count.executionConsents > 0 ||
      journey._count.executionCycles > 0 ||
      ['EXECUTION', 'TRIAGE', 'REPORT_REVIEW'].includes(journey.stage))
  )
    throw new ServiceError('Select a pre-execution stage before the first run permission or execution.', 'CONFLICT')
  await tx.journeyStagePin.create({
    data: { targetProjectId, journeyId, stageVersionId, insertionPoint: row.insertionPoint },
  })
  return version
}

export async function readJourneyStagePins(project: string, journey: string, client: PrismaClient = prisma) {
  const rows = await client.journeyStagePin.findMany({
    where: { targetProjectId: id.parse(project), journeyId: id.parse(journey) },
    include: { stageVersion: true },
    orderBy: { insertionPoint: 'asc' },
  })
  return rows.map(row => readJourneyStageVersion(row.stageVersion))
}
