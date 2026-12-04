import { createHash } from 'node:crypto'
import {
  bootstrapGuardSetBeforeDigest,
  orderBootstrapDomainEpochs,
  type BootstrapDomainEpoch,
  type BootstrapGuardSummary,
} from './shared-resource-bootstrap-contract'
import { isSharedResourceDigest, isSharedResourceId, canonicalSharedResourceJson } from './shared-resource-contract'

/**
 * Canonical bytes for the additive V2 clean-publication record. Recording or
 * reading these bytes confers no authority to issue or consume coverage.
 */
export function encodeCleanPublicationBindingV2(input: {
  projectId: string
  draftId: string
  draftVersion: number
  suiteId: string
  draftContentDigest: string
  releaseManifestDigest: string
  schemaDigest: string
  profileDigest: string
  censusDigest: string
  descriptorDigest: string
  before: readonly BootstrapDomainEpoch[]
  after: readonly BootstrapDomainEpoch[]
  guards: readonly BootstrapGuardSummary[]
}) {
  const {
    projectId,
    draftId,
    draftVersion,
    suiteId,
    draftContentDigest,
    releaseManifestDigest,
    schemaDigest,
    profileDigest,
    censusDigest,
    descriptorDigest,
    guards,
  } = input
  if (
    ![projectId, draftId, suiteId].every(isSharedResourceId) ||
    !Number.isSafeInteger(draftVersion) ||
    draftVersion < 1 ||
    ![draftContentDigest, releaseManifestDigest, schemaDigest, profileDigest, censusDigest, descriptorDigest].every(
      isSharedResourceDigest,
    )
  )
    throw new Error('Invalid V2 clean-publication binding identity')
  const before = orderBootstrapDomainEpochs(input.before)
  const after = orderBootstrapDomainEpochs(input.after)
  if (before.some((row, i) => after[i]?.epoch !== row.epoch + 1))
    throw new Error('Invalid V2 clean-publication epoch transition')
  if (
    guards.length !== 2 ||
    !guards.some(row => row.kind === 'MODULE') ||
    !guards.some(row => row.kind === 'TEST_SUITE' && row.resourceId === suiteId) ||
    guards.some(
      row =>
        row.coverageState !== 'COMPLETE_V1' ||
        row.coverageDigest === null ||
        row.resourceState !== 'LIVE' ||
        row.deletedAt !== null,
    )
  )
    throw new Error('Invalid V2 retained suite and module guards')
  const retainedGuardSetDigest = bootstrapGuardSetBeforeDigest(guards)
  // The V1 hash helper accepts only V1 domains. Keep that interpretation intact.
  const body = canonicalSharedResourceJson({
    version: 2,
    projectId,
    draftId,
    draftVersion,
    suiteId,
    draftContentDigest,
    releaseManifestDigest,
    schemaDigest,
    profileDigest,
    censusDigest,
    descriptorDigest,
    before,
    after,
    retainedGuardSetDigest,
  })
  return {
    body,
    digest: createHash('sha256').update('APPRAISEJS_CLEAN_PUBLICATION_BINDING_V2\n').update(body).digest('hex'),
  }
}
