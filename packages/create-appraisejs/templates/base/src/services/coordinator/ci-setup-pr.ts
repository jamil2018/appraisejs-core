import { createHash } from 'node:crypto'
import { z } from 'zod'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { ServiceError } from '@/services/shared/errors'
import { reviewCiSetup } from './ci-setup-review'

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
const confirmation = z
  .object({
    action: z.literal('CREATE_DRAFT_SETUP_PR'),
    exportFingerprint: fingerprint,
    reviewFingerprint: fingerprint,
  })
  .strict()

export type CiSetupDraftIntent = Readonly<{
  operationId: string
  projectId: string
  checkoutPath: string
  baseBranch: string
  baseCommit: string
  exportFingerprint: string
  reviewFingerprint: string
  files: ReadonlyMap<string, string>
}>

export type CiSetupDraftReceipt = Readonly<{
  operationId: string
  draftId: string
  branch: string
  baseBranch: string
  baseCommit: string
  commit: string
  status: 'draft' | 'base-changed'
}>

export interface CiSetupDraftTransport {
  /** Reconcile the exact draft, or create one while the reviewed base still matches. */
  createDraft(intent: CiSetupDraftIntent, recheck: () => Promise<void>): Promise<CiSetupDraftReceipt>
}

const stale = () =>
  new ServiceError(
    'The CI setup destination or export changed. Open a fresh review before confirming.',
    'CONFLICT',
    409,
    { reason: 'SETUP_PR_REVIEW_STALE' },
  )

/** Internal confirmation boundary shared by explicitly configured transports. */
export async function confirmCiSetupPr(
  project: Pick<ActiveProjectContext, 'id' | 'kind' | 'canonicalPath'>,
  input: unknown,
  transport?: CiSetupDraftTransport,
  review: typeof reviewCiSetup = reviewCiSetup,
): Promise<CiSetupDraftReceipt> {
  const parsed = confirmation.safeParse(input)
  if (!parsed.success) throw new ServiceError('Explicitly confirm the exact CI setup review.', 'VALIDATION', 400)
  if (!transport)
    throw new ServiceError('A CI setup PR transport has not been authorized.', 'CONFLICT', 409, {
      reason: 'SETUP_PR_TRANSPORT_UNAVAILABLE',
    })

  const { exportFingerprint, reviewFingerprint } = parsed.data
  async function currentReview() {
    const result = await review(project, exportFingerprint, reviewFingerprint)
    if (
      result.status !== 'ready' ||
      !('checkout' in result) ||
      result.reviewFingerprint !== reviewFingerprint ||
      result.exportFingerprint !== exportFingerprint
    )
      throw stale()
    return result
  }

  const current = await currentReview()
  const { path: checkoutPath, branch: baseBranch, commit: baseCommit } = current.checkout
  const identity = { projectId: project.id, checkoutPath, baseBranch, baseCommit, exportFingerprint, reviewFingerprint }
  const operationId = createHash('sha256')
    .update('appraise.ci-setup-draft/v1\n')
    .update(JSON.stringify(identity))
    .digest('hex')
  return transport.createDraft({ ...identity, operationId, files: current.files }, async () => {
    await currentReview()
  })
}
