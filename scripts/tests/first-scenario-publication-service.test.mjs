import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { canonicalReleaseManifest } from '../first-scenario-review/official-release.mjs'
import { measureFixtureInstallation, sha256 } from './fixtures/first-publication-installed-binding.mjs'

const source = fileURLToPath(new URL('../../', import.meta.url))
const childScript = 'scripts/tests/first-scenario-publication-service-child.ts'
const custodyPath = 'src/services/authoring/first-publication-v2-custody.ts'

test('isolated signed fixture runs the exact V2 app writer, with production refusing the same fixture credentials', () => {
  // Adjacent to the checkout so dependency files can be linked read-only. No npm/cache setup shortcuts
  // affect the signed measurement, and the fixture never writes a linked file.
  const fixture = mkdtempSync(join(source, '..', 'first-publication-service-'))
  const install = join(fixture, 'installation')
  const database = join(fixture, 'project.db')
  mkdirSync(install)
  mkdirSync(join(install, '.appraise'), { mode: 0o700 })
  const env = {
    ...process.env,
    DATABASE_URL: 'file:' + database,
    NODE_ENV: 'production',
    APPRAISE_PUBLICATION_SERVICE_FIXTURE: fixture,
  }
  delete env.NODE_OPTIONS
  delete env.TSX_TSCONFIG_PATH
  function run(args) {
    try {
      return execFileSync(process.execPath, args, {
        cwd: install,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw new Error(String(error.stderr || error.message), { cause: error })
    }
  }
  try {
    for (const path of [
      'src',
      'scripts',
      'config',
      'prisma',
      'e2e',
      'packages',
      'package.json',
      'package-lock.json',
      'next.config.ts',
      'tsconfig.json',
      'tsconfig.build.json',
      'cucumber.mjs',
    ]) {
      cpSync(join(source, path), join(install, path), {
        recursive: true,
        filter: path =>
          !/(^|\/)(node_modules|\.git|\.next|graphify-out|template|test-results|playwright-report)(\/|$)/u.test(path) &&
          !/\.(db(?:-wal|-shm|-journal)?|log|tsbuildinfo)$/u.test(path),
      })
    }
    for (const path of ['node_modules', 'packages/appraisejs/node_modules'])
      execFileSync('cp', ['-al', '--', join(source, path), join(install, path)])
    const originalCustody = readFileSync(join(install, custodyPath))
    copyFileSync(
      join(source, 'scripts/tests/fixtures/first-publication-v2-custody.fixture.ts'),
      join(install, custodyPath),
    )
    const { binding, dependencies } = measureFixtureInstallation(install)
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const manifest = Buffer.from(
      canonicalReleaseManifest({
        version: 1,
        purpose: 'appraisejs-publishing-release/v1',
        keyId: 'sha256:' + sha256(publicKey.export({ type: 'spki', format: 'der' })),
        binding,
        dependencies,
      }),
    )
    writeFileSync(join(fixture, 'fixture-anchor.pem'), publicKey.export({ format: 'pem', type: 'spki' }), {
      mode: 0o600,
    })
    writeFileSync(join(fixture, 'install-manifest.json'), manifest, { mode: 0o600 })
    writeFileSync(
      join(fixture, 'install-manifest.sig'),
      sign(null, Buffer.concat([Buffer.from('APPRAISEJS-PUBLISHING-RELEASE-V1\n'), manifest]), privateKey),
      { mode: 0o600 },
    )
    run(['e2e/apply-migrations.mjs'])
    const positive = run(['--import', 'tsx', childScript])
    assert.match(positive, /FIXTURE_PUBLICATION/)
    console.log(positive.trim())
    console.log(
      'FIXTURE_INSTALL',
      JSON.stringify({
        manifestSha256: sha256(manifest),
        ...binding,
        dependencies,
        node: process.version,
        platform: process.platform,
        arch: process.arch,
      }),
    )

    writeFileSync(join(install, custodyPath), originalCustody)
    const retainedRefusal = run(['--import', 'tsx', childScript, 'official-retained-refusal'])
    assert.match(retainedRefusal, /PRODUCTION_RETAINED_REFUSAL: committed V2 rows supply no authority/)
    console.log(retainedRefusal.trim())
    rmSync(join(fixture, 'workspace'), { recursive: true })
    rmSync(database)
    run(['e2e/apply-migrations.mjs'])
    const negative = run(['--import', 'tsx', childScript, 'official-refusal'])
    assert.match(negative, /PRODUCTION_REFUSAL: no official anchor, no writes/)
    console.log(negative.trim())
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
