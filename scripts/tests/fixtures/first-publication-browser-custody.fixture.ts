import { execFileSync } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** This module replaces the stock adapter only in an unpacked, disposable browser fixture. */
export async function withFirstPublicationV2Custody<T>(
  operation: (authority: {
    releaseManifestDigest: string
    artifactCustodyDigest: string
    assertCurrent(): void
  }) => Promise<T>,
) {
  const root = process.cwd()
  const fixture = process.env.APPRAISE_PUBLICATION_SERVICE_FIXTURE
  if (
    !fixture ||
    dirname(root) !== fixture ||
    !fixture.includes('/first-publication-service-packaged-') ||
    process.env.DATABASE_URL !== 'file:' + join(fixture, 'project.db')
  ) {
    throw new Error('Disposable installed browser fixture required')
  }
  const database = join(fixture, 'project.db')
  const databaseIdentity = () => {
    const stat = lstatSync(database, { bigint: true })
    if (!stat.isFile() || realpathSync(database) !== database) throw new Error('Installed fixture database changed')
    return `${stat.dev}:${stat.ino}`
  }
  const verify = () =>
    execFileSync(process.execPath, ['scripts/tests/first-publication-browser-install.mjs', 'verify'], {
      cwd: root,
      encoding: 'utf8',
    }).trim()
  const observedDatabase = databaseIdentity()
  const verified = verify()
  const { releaseManifestDigest, artifactCustodyDigest } = JSON.parse(verified)
  return operation({
    releaseManifestDigest,
    artifactCustodyDigest,
    assertCurrent() {
      if (databaseIdentity() !== observedDatabase || verify() !== verified) {
        throw new Error('Installed fixture custody changed')
      }
    },
  })
}
