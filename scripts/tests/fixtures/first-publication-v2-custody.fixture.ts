import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { inspectReleaseSignature } from '@/../scripts/first-scenario-review/official-release.mjs'
import {
  fixtureArtifactIdentity,
  measureFixtureInstallation,
  sha256,
} from '@/../scripts/tests/fixtures/first-publication-installed-binding.mjs'

// Copied over the always-refusing custody module only in a separately staged fixture.
// The fixture key and artifact lease are never loaded by the packaged product.
export async function withFirstPublicationV2Custody<T>(
  operation: (custody: {
    releaseManifestDigest: string
    artifactCustodyDigest: string
    assertCurrent(): void
  }) => Promise<T>,
): Promise<T> {
  const fixture = process.env.APPRAISE_PUBLICATION_SERVICE_FIXTURE
  const root = process.cwd()
  if (
    !fixture ||
    dirname(root) !== fixture ||
    !fixture.includes('/first-publication-service-') ||
    process.env.DATABASE_URL !== 'file:' + join(fixture, 'project.db')
  )
    throw new Error('Disposable publication fixture identity required')
  const anchor = readFileSync(join(fixture, 'fixture-anchor.pem'))
  const manifest = readFileSync(join(fixture, 'install-manifest.json'))
  const signature = readFileSync(join(fixture, 'install-manifest.sig'))
  const verifyInstall = () => {
    const { binding, dependencies } = measureFixtureInstallation(root)
    const observation = inspectReleaseSignature(manifest, signature, anchor, binding, dependencies)
    if (observation.status !== 'verified') throw new Error(observation.code)
  }
  const artifactRoot = join(root, '.appraise')
  const database = join(fixture, 'project.db')
  const dbIdentity = () => {
    const row = lstatSync(database, { bigint: true })
    if (!row.isFile() || realpathSync(database) !== database) throw new Error('FIXTURE_DATABASE_CUSTODY_CHANGED')
    return `${row.dev}:${row.ino}`
  }
  verifyInstall()
  const artifactCustodyDigest = fixtureArtifactIdentity(root)
  const databaseIdentity = dbIdentity()
  return operation({
    releaseManifestDigest: sha256(manifest),
    artifactCustodyDigest,
    assertCurrent() {
      // An injected late failure demonstrates rollback after the real case and receipt inserts.
      if (process.env.APPRAISE_FIXTURE_LOSE_CUSTODY === 'true') mkdirSync(join(artifactRoot, 'unexpected'))
      if (dbIdentity() !== databaseIdentity) throw new Error('FIXTURE_DATABASE_CUSTODY_CHANGED')
      if (fixtureArtifactIdentity(root) !== artifactCustodyDigest) throw new Error('FIXTURE_ARTIFACT_CUSTODY_CHANGED')
      verifyInstall()
    },
  })
}
