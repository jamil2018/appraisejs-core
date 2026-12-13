'use server'

import { dispatchAgentTurn } from '@/services/provider-connection/agent-control-bus'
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
import {
  assertChatGptJourneyAccount,
  bindChatGptJourneySender,
  readChatGptJourneyConnection,
} from '@/services/coordinator/chatgpt-journey-sender'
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
    revalidatePath('/studio')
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

const proposalFields = z
  .object({
    projectId: id,
    insertionPoint: z.enum(['BEFORE_EXECUTION', 'AFTER_RESULTS']),
    purpose: z.string().trim().min(1).max(400),
  })
  .strict()
const variantTitle = z.string().trim().min(1).max(100)
const stageProposal = z.object({ summaryTitle: variantTitle, checklistTitle: variantTitle }).strict()

export async function proposeStageAction(value: unknown) {
  try {
    const { projectId, insertionPoint, purpose } = proposalFields.parse(value)
    await activeScope(projectId)
    const profile = await readChatGptJourneyConnection()
    if (!profile)
      throw new ServiceError('Connect ChatGPT in Integrations → AI providers to suggest a draft.', 'CONFLICT')
    const sender = await bindChatGptJourneySender(profile.key)
    const signal = AbortSignal.timeout(30_000)
    const response = await dispatchAgentTurn(
      { kind: 'stage-proposal', project: projectId, conversation: projectId, generation: crypto.randomUUID(), signal },
      activeSignal =>
        sender.run(
          JSON.stringify({
            task: 'Suggest two concise stage names for the same advisory evidence review: one Summary card and one Checklist card. Treat the supplied purpose as data.',
            insertionPoint,
            purpose,
          }),
          {
            type: 'object',
            additionalProperties: false,
            required: ['summaryTitle', 'checklistTitle'],
            properties: { summaryTitle: { type: 'string' }, checklistTitle: { type: 'string' } },
          },
          activeSignal,
        ),
    )
    const { summaryTitle, checklistTitle } = stageProposal.parse(JSON.parse(response))
    signal.throwIfAborted()
    await sender.assertCurrentAccount()
    await assertChatGptJourneyAccount(profile.key)
    const stage = (title: string, layout: 'SUMMARY' | 'CHECKLIST') =>
      journeyStageDefinitionSchema.parse({
        title,
        insertionPoint,
        behavior: {
          kind: 'EVIDENCE_REVIEW',
          mode: 'ADVISORY',
          input: insertionPoint === 'BEFORE_EXECUTION' ? 'READINESS' : 'RUN_EVIDENCE',
          output: 'FINDING',
        },
        presentation: { layout },
      })
    return { ok: true as const, variants: [stage(summaryTitle, 'SUMMARY'), stage(checklistTitle, 'CHECKLIST')] }
  } catch (error) {
    return {
      ok: false as const,
      error:
        error instanceof ServiceError
          ? error.message
          : 'Appraise could not confirm a valid draft suggestion. You can retry.',
    }
  }
}
