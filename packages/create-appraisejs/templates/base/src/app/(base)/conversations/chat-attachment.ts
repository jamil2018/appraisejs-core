import { notFound } from 'next/navigation'

import { chatContextReferenceFromJourney, type ChatContextReference } from '@/lib/conversation/chat-context'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { journeyRecordReferenceSchema } from '@/lib/quality-journey/record-context'
import { loadChatContext } from '@/services/conversation/chat-context-service'

export type ContextParams = { project?: string; kind?: string; record?: string; step?: string }

function attachmentReference({ kind, record, step }: ContextParams): ChatContextReference {
  if (step !== undefined) {
    const id = qualityJourneyIdentifierSchema.safeParse(record)
    const stepId = qualityJourneyIdentifierSchema.safeParse(step)
    if (kind !== 'report' || !id.success || !stepId.success) notFound()
    return { kind: 'REPORT', id: id.data, reportStepId: stepId.data }
  }
  if (kind === 'quality-journey') {
    const id = qualityJourneyIdentifierSchema.safeParse(record)
    if (!id.success) notFound()
    return { kind: 'QUALITY_JOURNEY', id: id.data }
  }
  const reference = journeyRecordReferenceSchema.safeParse({ kind, id: record })
  if (!reference.success) notFound()
  return chatContextReferenceFromJourney(reference.data)
}

export async function loadChatAttachment(projectId: string, params: ContextParams) {
  if (params.kind === undefined && params.record === undefined && params.step === undefined) return undefined
  return (await loadChatContext(projectId, attachmentReference(params))) ?? notFound()
}
