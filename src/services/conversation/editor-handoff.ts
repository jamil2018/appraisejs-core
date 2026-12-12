import { createHash } from 'node:crypto'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { ServiceError } from '@/services/shared/errors'

export const scenarioEditorPrefill = z
  .object({
    kind: z.literal('scenario'),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().max(320),
  })
  .strict()
export const moduleEditorPrefill = z
  .object({
    kind: z.literal('module'),
    name: z.string().trim().min(1).max(120),
  })
  .strict()
export const locatorEditorPrefill = z
  .object({
    kind: z.literal('locator'),
    name: z.string().trim().min(1).max(120),
  })
  .strict()
export const stepEditorPrefill = z
  .object({
    kind: z.literal('step-definition'),
    title: z.string().trim().min(3).max(100),
    description: z.string().trim().min(1).max(320),
    signature: z.string().trim().min(3).max(160),
  })
  .strict()
export const editorPrefill = z.discriminatedUnion('kind', [
  scenarioEditorPrefill,
  moduleEditorPrefill,
  locatorEditorPrefill,
  stepEditorPrefill,
])
export const editorRecordKinds = {
  scenario: 'TEST_CASE',
  module: 'MODULE',
  locator: 'LOCATOR',
  'step-definition': 'STEP_DEFINITION',
} as const
export type EditorPrefill = z.infer<typeof editorPrefill>

const receipt = z.object({ conversationId: z.string().uuid(), messageId: z.string().uuid() }).strict()
export const stepDraftOfferSchema = receipt.extend({ projectId: z.string().min(1).max(200) })
export type StepDraftOffer = z.infer<typeof stepDraftOfferSchema>

export function stepDraftOfferId(value: StepDraftOffer) {
  const bytes = createHash('sha256')
    .update(JSON.stringify(['appraise-step-draft-offer-v1', value.projectId, value.conversationId, value.messageId]))
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hash = bytes.toString('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`
}

/** Resolve a suggestion shown in this project. The native editor owns validation and Save. */
async function loadEditorHandoff<K extends EditorPrefill['kind']>(
  projectId: string,
  kind: K,
  conversationId?: string,
  messageId?: string,
): Promise<{ prefill: Extract<EditorPrefill, { kind: K }>; createdAt: Date } | undefined> {
  if (conversationId === undefined && messageId === undefined) return undefined
  const scope = receipt.safeParse({ conversationId, messageId })
  const unavailable = () =>
    new ServiceError('The saved editor suggestion is unavailable in this project.', 'NOT_FOUND', 404)
  if (!scope.success) throw unavailable()
  const message = await prisma.projectConversationMessage.findFirst({
    where: {
      id: scope.data.messageId,
      conversationId: scope.data.conversationId,
      conversation: { targetProjectId: projectId },
      role: 'APPRAISE',
    },
    select: { recordsJson: true, createdAt: true },
  })
  if (!message?.recordsJson) throw unavailable()
  let raw: unknown
  try {
    raw = JSON.parse(message.recordsJson)
  } catch {
    throw unavailable()
  }
  const records = z
    .array(z.object({ kind: z.string(), id: z.string(), destination: z.literal('create'), editorPrefill }))
    .max(8)
  const row = (Array.isArray(raw) ? raw : []).filter(
    value => value && typeof value === 'object' && 'editorPrefill' in value,
  )
  const candidates = records.safeParse(row)
  const expectedRecord = editorRecordKinds[kind]
  const result = candidates.data?.find(
    record => record.kind === expectedRecord && record.id === projectId && record.editorPrefill.kind === kind,
  )?.editorPrefill
  if (!result) throw unavailable()
  return { prefill: result as Extract<EditorPrefill, { kind: K }>, createdAt: message.createdAt }
}

export async function readEditorHandoff<K extends EditorPrefill['kind']>(
  projectId: string,
  kind: K,
  conversationId?: string,
  messageId?: string,
) {
  return (await loadEditorHandoff(projectId, kind, conversationId, messageId))?.prefill
}

export async function readStepDraftOffer(value: StepDraftOffer) {
  const offer = await loadEditorHandoff(value.projectId, 'step-definition', value.conversationId, value.messageId)
  if (!offer) throw new ServiceError('This Step Definition proposal is no longer available.', 'NOT_FOUND', 404)
  return { ...offer, draftId: stepDraftOfferId(value) }
}
