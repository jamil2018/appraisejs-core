import type { Prisma } from '@prisma/client'

import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { ServiceError } from '@/services/shared/errors'
import { activeKnowledge, type KnowledgeItem } from '@/services/coordinator/project-knowledge-service'
import { shareableKnowledge, understandingId } from '@/services/coordinator/project-understandings'
import {
  projectPortableDefinitionsInTransaction,
  stablePortableId,
} from '@/services/repository-collaboration/projection-helpers'

const snapshotDirectory = 'appraise/definitions/'
const localAddress =
  /(?:\b(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\b|\bfile:\/\/|(?:^|[\s"'])\/(?:Users|home|private|var)\/|[A-Za-z]:\\)/i

/** Portable authored definitions for a selected automation directory. No import path is exposed. */
export async function portableDefinitions(
  projectId: string,
  transaction: Prisma.TransactionClient,
): Promise<Map<string, string>> {
  const snapshot = await projectPortableDefinitionsInTransaction(transaction, projectId)
  const files = new Map<string, string>()
  for (const [path, bytes] of snapshot.files) {
    if (!reviewableText(bytes, 2 * 1024 * 1024) || localAddress.test(bytes)) {
      throw new ServiceError(`Portable definitions contain sensitive or local data in ${path}.`, 'CONFLICT', 409)
    }
    files.set(snapshotDirectory + path, bytes)
  }
  for (const [path, text] of portableKnowledge(projectId, await activeKnowledge(projectId, transaction)))
    files.set(path, text)
  return files
}

// Separate from the strict collaboration manifest. No database IDs, receipts, run logs or browser material.
export function portableKnowledge(projectId: string, items: KnowledgeItem[]) {
  const files = new Map<string, string>()
  for (const item of items) {
    const portableId = stablePortableId(projectId, 'understanding', understandingId(projectId, item))
    const features = [
      ...new Set(item.sources.flatMap(source => (source.features ?? []).map(feature => JSON.stringify(feature)))),
    ]
      .sort()
      .map(v => JSON.parse(v))
    const payload = {
      title: item.label ?? item.statement,
      statement: item.statement,
      kind: item.kind,
      route: item.route,
      features,
      needsReview: !!item.needsReview,
    }
    const text =
      JSON.stringify({ schemaVersion: 1, kind: 'understanding', portableId, archived: false, payload }, null, 2) + '\n'
    if (!shareableKnowledge(text) || localAddress.test(text))
      throw new ServiceError(
        'An understanding contains potentially sensitive or local data. Check the project before sharing.',
        'CONFLICT',
        409,
      )
    files.set('appraise/understandings/' + portableId + '.json', text)
  }
  return files
}
