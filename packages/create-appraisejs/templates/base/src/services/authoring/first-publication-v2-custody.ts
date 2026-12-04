import { inspectOfficialInstallerAnchor } from '../../../scripts/first-scenario-review/official-release.mjs'
import { ServiceError } from '@/services/shared/errors'

type FirstPublicationCustody = Readonly<{
  releaseManifestDigest: string
  artifactCustodyDigest: string
  assertCurrent(): void
}>

/**
 * The packaged entry point has no test configuration. Installer-owned live
 * artifact custody is required in addition to a valid release signature.
 */
export async function withFirstPublicationV2Custody<T>(
  operation: (custody: FirstPublicationCustody) => Promise<T>,
): Promise<T> {
  void operation
  const verification = inspectOfficialInstallerAnchor()
  const reason =
    verification.status === 'available'
      ? 'OFFICIAL_LIVE_INSTALLATION_CUSTODY_UNAVAILABLE'
      : 'OFFICIAL_INSTALLER_TRUST_UNAVAILABLE'
  throw new ServiceError('First publication requires a verified installation and artifact custody.', 'CONFLICT', 409, {
    reason,
  })
}
