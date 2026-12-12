import type { JourneyTemplateVersion, Prisma } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { qualityJourneyIdentifierSchema as id } from '@/lib/quality-journey/contracts'
import { ServiceError } from '@/services/shared/errors'
import { pinJourneyStageInTransaction, readJourneyStageVersion } from './journey-stage-registry'

const templateFields = z
  .object({
    templateKey: id.optional(),
    expectedVersion: z.number().int().nonnegative(),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(240),
    beforeStageVersionId: id.nullable(),
    afterStageVersionId: id.nullable(),
    archived: z.boolean(),
  })
  .strict()

async function referencedStages(
  tx: Prisma.TransactionClient,
  targetProjectId: string,
  template: Pick<JourneyTemplateVersion, 'beforeStageVersionId' | 'afterStageVersionId'>,
) {
  const points = [
    ['BEFORE_EXECUTION', template.beforeStageVersionId],
    ['AFTER_RESULTS', template.afterStageVersionId],
  ] as const
  const stages = []
  for (const [insertionPoint, stageId] of points) {
    if (!stageId) continue
    const row = await tx.journeyStageVersion.findFirst({ where: { id: stageId, targetProjectId, insertionPoint } })
    if (!row) throw new ServiceError('Choose a published stage for this point from the same project.', 'CONFLICT')
    stages.push(readJourneyStageVersion(row))
  }
  return stages
}

export async function listJourneyTemplates(targetProjectId: string) {
  const rows = await prisma.journeyTemplateVersion.findMany({
    where: { targetProjectId },
    orderBy: [{ templateKey: 'asc' }, { version: 'desc' }],
  })
  const seen = new Set<string>()
  return rows.filter(row => {
    if (seen.has(row.templateKey)) return false
    seen.add(row.templateKey)
    return !row.archived
  })
}

export async function saveJourneyTemplate(targetProjectId: string, raw: unknown) {
  const { templateKey = crypto.randomUUID(), expectedVersion, ...fields } = templateFields.parse(raw)
  return prisma.$transaction(async tx => {
    const newest = await tx.journeyTemplateVersion.findFirst({
      where: { targetProjectId, templateKey },
      orderBy: { version: 'desc' },
    })
    if ((newest?.version ?? 0) !== expectedVersion || newest?.archived)
      throw new ServiceError('This template changed. Reopen Studio before saving.', 'CONFLICT')
    await referencedStages(tx, targetProjectId, fields)
    return tx.journeyTemplateVersion.create({
      data: { targetProjectId, templateKey, version: expectedVersion + 1, ...fields },
    })
  })
}

export async function bindJourneyTemplate(
  tx: Prisma.TransactionClient,
  targetProjectId: string,
  journeyId: string,
  versionId: string,
) {
  const template = await tx.journeyTemplateVersion.findFirst({ where: { id: id.parse(versionId), targetProjectId } })
  const latest =
    template &&
    (await tx.journeyTemplateVersion.findFirst({
      where: { templateKey: template.templateKey, targetProjectId },
      orderBy: { version: 'desc' },
    }))
  if (!template || latest?.id !== template.id || template.archived)
    throw new ServiceError('Choose a current template from this project, or use Standard Journey.', 'CONFLICT')
  for (const stage of await referencedStages(tx, targetProjectId, template)) {
    await pinJourneyStageInTransaction(
      {
        targetProjectId,
        journeyId,
        stageVersionId: stage.id,
        definitionHash: stage.definitionHash,
      },
      tx,
    )
  }
  await tx.journeyTemplateSelection.create({ data: { journeyId, targetProjectId, templateVersionId: template.id } })
}
