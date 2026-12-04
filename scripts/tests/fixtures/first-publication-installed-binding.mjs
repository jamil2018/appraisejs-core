import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { sourceTree } from '../../first-scenario-review/inspect.mjs'
import { measureInstalledDependencies } from '../../first-scenario-review/installed-dependencies.mjs'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function fixtureArtifactIdentity(root) {
  const artifactRoot = join(root, '.appraise')
  const row = lstatSync(artifactRoot, { bigint: true })
  if (
    realpathSync(artifactRoot) !== artifactRoot ||
    !row.isDirectory() ||
    row.uid !== BigInt(process.getuid()) ||
    (row.mode & 0o077n) !== 0n ||
    readdirSync(artifactRoot).length
  )
    throw new Error('FIXTURE_ARTIFACT_CUSTODY_CHANGED')
  return sha256(JSON.stringify(['empty fixture artifact custody', String(row.dev), String(row.ino)]))
}

export function measureFixtureInstallation(root) {
  if (realpathSync(root) !== root) throw new Error('Fixture installation path changed')
  const reviewedPaths = [
    'scripts/first-scenario-review',
    'scripts/tests/fixtures/first-publication-installed-binding.mjs',
    'scripts/tests/first-scenario-publication-service-child.ts',
    'e2e/apply-migrations.mjs',
  ]
  function collect(path) {
    const entry = lstatSync(join(root, path))
    if (entry.isDirectory())
      return readdirSync(join(root, path))
        .sort()
        .flatMap(name => collect(path + '/' + name))
    if (!entry.isFile()) throw new Error('Fixture review inputs must be files')
    return [[path, sha256(readFileSync(join(root, path)))]]
  }
  const reviewedBytes = reviewedPaths.flatMap(collect)
  return {
    binding: {
      profile: 'disposable-first-publication-service/v2',
      source: sourceTree(root),
      artifactCustody: fixtureArtifactIdentity(root),
      reviewedInputs: sha256(JSON.stringify(reviewedBytes)),
      sqliteSchema: JSON.parse(readFileSync(join(root, 'scripts/first-scenario-review/storage-v2-pins.json'), 'utf8'))
        .sqliteSchemaSha256,
    },
    dependencies: measureInstalledDependencies(root),
  }
}
