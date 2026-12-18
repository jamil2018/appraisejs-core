import type { Prisma } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'

// Only a separately authorized deletion owner may discard dismissals. Confirmed replacements are history.
export async function planDecisionCleanup(tx: Prisma.TransactionClient, targetProjectId: string, caseIds?: string[]) {
  const rows = await tx.coverageDecision.findMany({
    where: {
      targetProjectId,
      ...(caseIds ? { OR: [{ olderId: { in: caseIds } }, { replacementId: { in: caseIds } }] } : {}),
    },
    select: { hash: true, decision: true },
    take: 4097,
  })
  if (rows.length > 4096 || rows.some(row => row.decision !== 'KEEP'))
    throw new ServiceError(
      'Confirmed test replacements are retained with the project and both tests. Permanent deletion is unavailable.',
      'CONFLICT',
      409,
    )
  const hashes = rows.map(row => row.hash)
  return async () => {
    if (!hashes.length) return
    const removed = await tx.coverageDecision.deleteMany({
      where: { targetProjectId, hash: { in: hashes }, decision: 'KEEP' },
    })
    if (removed.count !== hashes.length)
      throw new ServiceError('The coverage review changed. Refresh before deleting.', 'CONFLICT', 409)
  }
}
