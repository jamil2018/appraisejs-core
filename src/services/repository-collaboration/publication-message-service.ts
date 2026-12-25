import type { CollaborationOperation, Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

import { canonicalJson, collaborationHash, sharedChanges, sharedCommitMessage } from '@/lib/repository-collaboration'
import { ServiceError } from '@/services/shared/errors'

import { preparedExchange } from './shared-exchange-service'

type Transaction = Prisma.TransactionClient
const artifactKind = 'COMMIT_MESSAGE'

/** AppraiseJS writes the Appraise- lines itself, so a typed one could claim an acceptance that never happened. */
const messageSchema = z
  .string()
  .transform(value => value.replaceAll('\r\n', '\n').trim())
  .pipe(
    z
      .string()
      .min(1, 'Write a commit message.')
      .max(5000, 'Shorten the commit message to 5,000 characters or fewer.')
      .refine(value => !/[\x00-\x08\x0b-\x1f\x7f]/.test(value), 'The commit message has unsupported characters.')
      .refine(
        value => !/^\s*appraise-[a-z-]+\s*:/im.test(value),
        'Remove the lines that start with Appraise-. AppraiseJS adds its own.',
      ),
  )

function generatedPublicationMessage(operation: Pick<CollaborationOperation, 'preparedJson'>) {
  const { baselines, incoming } = preparedExchange(operation.preparedJson)
  const changes = sharedChanges(baselines, incoming)
  return sharedCommitMessage(
    `Publish ${changes.length} shared test ${changes.length === 1 ? 'change' : 'changes'} from AppraiseJS`,
    changes,
    [],
  )
}

/** The message the engineer wrote for this publication, or the generated one. */
export async function readPublicationMessage(
  client: Transaction | PrismaClient,
  operation: Pick<CollaborationOperation, 'id' | 'preparedJson'>,
): Promise<string> {
  const artifact = await client.collaborationOperationArtifact.findFirst({
    where: { operationId: operation.id, kind: artifactKind },
    orderBy: { revision: 'desc' },
    select: { payloadJson: true },
  })
  if (!artifact) return generatedPublicationMessage(operation)
  return z.object({ message: messageSchema }).parse(JSON.parse(artifact.payloadJson)).message
}

export async function recordPublicationMessage(transaction: Transaction, operationId: string, message: string) {
  const parsed = messageSchema.safeParse(message)
  if (!parsed.success) throw new ServiceError(parsed.error.issues[0]!.message, 'VALIDATION', 400)
  const operation = await transaction.collaborationOperation.findFirst({
    where: {
      id: operationId,
      intent: 'PUBLISH',
      steps: { some: { kind: 'CREATE_COMMIT', state: 'PENDING' } },
    },
    select: { id: true, preparedJson: true },
  })
  if (!operation) throw new ServiceError('This commit was already created, so its message is final.', 'CONFLICT', 409)
  if ((await readPublicationMessage(transaction, operation)) === parsed.data) return
  const payload = { message: parsed.data }
  const revision = await transaction.collaborationOperationArtifact.count({
    where: { operationId, kind: artifactKind },
  })
  await transaction.collaborationOperationArtifact.create({
    data: {
      operationId,
      kind: artifactKind,
      revision: revision + 1,
      payloadJson: canonicalJson(payload),
      payloadHash: collaborationHash(payload),
    },
  })
}
