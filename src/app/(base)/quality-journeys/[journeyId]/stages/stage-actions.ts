'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema as id } from '@/lib/quality-journey/contracts'
import { journeyStageDefinitionSchema, journeyStageFixtureSchema } from '@/lib/quality-journey/stage-definition'
import {
  pinJourneyStage,
  previewJourneyStageForPublication,
  publishJourneyStage,
} from '@/services/coordinator/journey-stage-registry'
import { ServiceError } from '@/services/shared/errors'

const previewFields = z
  .object({ projectId: id, definition: journeyStageDefinitionSchema, fixture: journeyStageFixtureSchema })
  .strict()
const publishFields = previewFields
  .extend({
    stageKey: z.string().max(80),
    expectedVersion: z.number().int().nonnegative(),
    previewHash: z.string().max(80),
  })
  .strict()
const pinFields = z
  .object({ projectId: id, journeyId: id, stageVersionId: id, definitionHash: z.string().max(80) })
  .strict()

async function activeScope(projectId: string) {
  const project = await requireActiveProjectForMutation()
  if (project.id !== projectId) throw new ServiceError('The selected stage belongs to another project.', 'CONFLICT')
  return project.id
}

function message(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0]?.message || 'The stage details are invalid.'
  return error instanceof Error ? error.message : 'The stage operation could not be completed.'
}

export async function previewStageAction(value: unknown) {
  try {
    const input = previewFields.parse(value)
    await activeScope(input.projectId)
    return { ok: true as const, preview: previewJourneyStageForPublication(input.definition, input.fixture) }
  } catch (error) {
    return { ok: false as const, error: message(error) }
  }
}

export async function publishStageAction(value: unknown) {
  try {
    const { projectId, ...input } = publishFields.parse(value)
    const version = await publishJourneyStage({ ...input, targetProjectId: await activeScope(projectId) })
    revalidatePath('/quality-journeys/[journeyId]/stages', 'page')
    return { ok: true as const, version }
  } catch (error) {
    return { ok: false as const, error: message(error) }
  }
}

export async function pinStageAction(value: unknown) {
  try {
    const { projectId, ...input } = pinFields.parse(value)
    const version = await pinJourneyStage({ ...input, targetProjectId: await activeScope(projectId) })
    const path = `/quality-journeys/${encodeURIComponent(input.journeyId)}`
    revalidatePath(path)
    revalidatePath(path + '/stages')
    return { ok: true as const, version }
  } catch (error) {
    return { ok: false as const, error: message(error) }
  }
}
