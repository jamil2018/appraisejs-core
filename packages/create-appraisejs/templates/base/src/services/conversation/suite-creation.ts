import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { testSuiteSchema, type TestSuite } from '@/constants/form-opts/test-suite-form-opts'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { ServiceError } from '@/services/shared/errors'
import { createTestSuiteInTransaction } from '@/services/test-suite/test-suite-service'
import { suitePrefillSchema } from './suite-prefill'

export function answerSuiteCreation(targetProjectId: string, title?: string) {
  const name = title?.trim()
  if (title !== undefined && !suitePrefillSchema.safeParse({ name }).success)
    return { content: 'What name should the suite use? Enter between 3 and 160 characters.', records: [] }
  const record: ConversationRecord = {
    kind: 'TEST_SUITE',
    destination: 'create',
    id: targetProjectId,
    title: 'Review test suite',
    suitePrefill: name ? { name } : {},
  }
  return {
    content: 'Review the suite details and choose its module. Save the form to create the suite.',
    records: [record],
  }
}

const suiteOfferScopeSchema = z
  .object({
    targetProjectId: z.string().min(1).max(200),
    conversationId: z.string().uuid(),
    messageId: z.string().uuid(),
  })
  .strict()
export type SuiteOfferScope = z.infer<typeof suiteOfferScopeSchema>

function receiptId(messageId: string) {
  return `suite-created:${messageId}`
}

export async function readSuiteOffer(scope: SuiteOfferScope, db: Prisma.TransactionClient = prisma) {
  if (!suiteOfferScopeSchema.safeParse(scope).success)
    throw new ServiceError('The suite offer reference is invalid.', 'VALIDATION')
  const where = {
    conversationId: scope.conversationId,
    conversation: { targetProjectId: scope.targetProjectId },
    role: 'APPRAISE' as const,
  }
  const message = await db.projectConversationMessage.findFirst({
    where: { ...where, id: scope.messageId },
    select: { id: true, recordsJson: true },
  })
  if (!message) throw new ServiceError('This suite offer is unavailable in the active project.', 'NOT_FOUND')
  const records: ConversationRecord[] = JSON.parse(message.recordsJson ?? '[]')
  const offer = records.find(
    r => r.kind === 'TEST_SUITE' && r.destination === 'create' && r.id === scope.targetProjectId,
  )
  const prefill = suitePrefillSchema.safeParse(offer?.suitePrefill)
  if (!prefill.success) throw new ServiceError('This suite offer is unavailable in the active project.', 'NOT_FOUND')
  const id = receiptId(message.id)
  const receipt = await db.projectConversationMessage.findFirst({
    where: { ...where, id },
    select: { requestHash: true },
  })
  return { prefill: prefill.data, receipt, receiptId: id }
}

export async function confirmSuiteOffer(scope: SuiteOfferScope, value: TestSuite, db: PrismaClient = prisma) {
  const parsed = testSuiteSchema.safeParse(value)
  if (!parsed.success) throw new ServiceError(parsed.error.issues[0].message, 'VALIDATION')
  const input = parsed.data
  const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  await db.$transaction(async tx => {
    const { receipt, receiptId: id } = await readSuiteOffer(scope, tx)
    if (receipt) {
      if (receipt.requestHash !== digest)
        throw new ServiceError(
          'This offer was already saved with other details. Open its conversation to review the suite.',
          'CONFLICT',
        )
      return
    }
    const suite = await createTestSuiteInTransaction(tx, input, scope.targetProjectId)
    const conversation = await tx.projectConversation.update({
      where: { id: scope.conversationId, targetProjectId: scope.targetProjectId },
      data: { nextOrdinal: { increment: 1 } },
    })
    const record: ConversationRecord = { kind: 'TEST_SUITE', id: suite.id, title: suite.name }
    await tx.projectConversationMessage.create({
      data: {
        id,
        conversationId: scope.conversationId,
        ordinal: conversation.nextOrdinal - 1,
        role: 'APPRAISE',
        content: `Created test suite “${suite.name}”.`,
        recordsJson: JSON.stringify([record]),
        requestHash: digest,
        turnId: id,
      },
    })
  })
}
