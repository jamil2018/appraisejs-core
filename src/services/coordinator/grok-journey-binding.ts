import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { cursorAccountFingerprint } from '@/services/provider-connection/cursor-connection-service'
import { ServiceError } from '@/services/shared/errors'

export const grokDispatchIdentity = z.object({
  accountFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  billingMode: z.enum(['browser', 'api-key']),
  sdkVersion: z.string().min(1),
  protocol: z.literal('cursor-sdk/v1'),
})

export function requireGrokAccount() {
  const fingerprint = cursorAccountFingerprint()
  if (!fingerprint) throw new ServiceError('Connect Grok Build before starting a Journey.', 'CONFLICT')
  return fingerprint
}

// Previous providers could have eligible queued work with no attempt yet. Only
// an SDK-era creation can authorize automatic progression on this account.
export async function grokJourneyMatches(
  tx: Prisma.TransactionClient,
  scope: { journeyId: string; targetProjectId: string },
  account = cursorAccountFingerprint(),
) {
  if (!account) return false
  const created = await tx.qualityJourneyEvent.findFirst({
    where: {
      journeyId: scope.journeyId,
      targetProjectId: scope.targetProjectId,
      sequence: 1,
      eventType: 'JOURNEY_CREATED',
    },
    select: { payloadJson: true },
  })
  return !!created && JSON.parse(created.payloadJson)?.grokSdkAccount === account
}

export const grokReconnect =
  'Reconnect the original Grok Build account and billing mode. For a legacy Journey, review the saved work and start a new Journey.'

export function grokCleanupEvidence(raw: string | null) {
  const identity = JSON.parse(raw ?? 'null')
  if (identity?.provider !== 'CURSOR') return
  if (identity.protocol === 'cursor-acp/v1') return 'CURSOR_ACP_CHILD_CLOSED'
  if (grokDispatchIdentity.safeParse(identity).success) return 'CURSOR_SDK_DISPOSED'
}
