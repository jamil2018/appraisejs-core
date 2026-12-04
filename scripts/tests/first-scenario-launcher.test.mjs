import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { measureInstalledDependencies } from '../first-scenario-review/installed-dependencies.mjs'
import { canonicalReleaseManifest, inspectReleaseSignature } from '../first-scenario-review/official-release.mjs'

test('the installed launcher binds resolved inputs and refuses unreviewed traces or runtime overrides', () => {
  const root = mkdtempSync(join(tmpdir(), 'appraise-launcher-probe-'))
  const build = join(root, '.next')
  function file(name, bytes = 'fixture') {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
    return path
  }
  const json = (name, value) => file(name, JSON.stringify(value))
  const trace = (name, files) => json(name, { version: 1, files })
  try {
    json('package.json', {
      scripts: { start: 'node scripts/start-local.mjs start', 'sync-step-definitions': 'fixture' },
    })
    for (const path of [
      'scripts/start-local.mjs',
      'scripts/lib/local-startup.mjs',
      'scripts/lib/built-in-readiness.mjs',
      'scripts/lib/runtime-readiness.mjs',
      'scripts/lib/operation-handler-source-readiness.mjs',
      'scripts/lib/database-compatibility.mjs',
      'scripts/lib/migration-inventory.mjs',
      'scripts/generate-operation-handler-source-hash.mjs',
      'packages/cucumber-runtime/dist/index.js',
      'packages/cucumber-runtime/dist/hooks.js',
      'node_modules/next/dist/bin/next',
      'node_modules/.prisma/client/default.js',
      'node_modules/.prisma/client/libquery_engine-fixture.so.node',
      '.next/server/app/page.js',
    ])
      file(path)
    json('node_modules/@prisma/client/package.json', { main: 'default.js' })
    file('node_modules/@prisma/client/default.js')
    json('.next/required-server-files.json', { files: ['.next/server/app/page.js'] })
    json('.next/server/app-paths-manifest.json', { '/page': 'app/page.js' })
    mkdirSync(join(build, 'node_modules'))
    symlinkSync('../../node_modules/next', join(build, 'node_modules', 'next-alias'))
    trace('.next/next-server.js.nft.json', ['../node_modules/next/dist/bin/next', 'node_modules/next-alias'])
    trace('.next/next-minimal-server.js.nft.json', [])
    trace('.next/server/app/page.js.nft.json', [])
    const probe = file(
      'probe.mjs',
      `
      import { measureInstalledLauncher } from ${JSON.stringify(
        new URL('../first-scenario-review/installed-launcher.mjs', import.meta.url).href,
      )}
      try {
        console.log(JSON.stringify(measureInstalledLauncher(process.argv[2], process.argv[3])))
      } catch (error) {
        console.log(JSON.stringify({ code: error.code, counts: error.counts }))
      }
    `,
    )
    const env = { PATH: dirname(process.execPath) + ':' + process.env.PATH }
    const run = overrides => {
      const child = spawnSync(process.execPath, [probe, root, build], {
        encoding: 'utf8',
        env: { ...env, ...overrides },
      })
      assert.equal(child.status, 0, child.stderr)
      return JSON.parse(child.stdout)
    }
    const first = run()
    assert.equal(first.traceCount, 3)
    assert.equal(first.dependencyDirectoryCount, 1)
    assert.equal(first.nextEntry, 'node_modules/next/dist/bin/next')
    assert.equal(first.prismaEngine, 'node_modules/.prisma/client/libquery_engine-fixture.so.node')
    const dependencies = measureInstalledDependencies(root)
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const binding = { installedLauncher: first }
    const keyId =
      'sha256:' +
      createHash('sha256')
        .update(publicKey.export({ type: 'spki', format: 'der' }))
        .digest('hex')
    const manifest = Buffer.from(
      canonicalReleaseManifest({
        version: 1,
        purpose: 'appraisejs-publishing-release/v1',
        keyId,
        binding,
        dependencies,
      }),
    )
    const signature = sign(
      null,
      Buffer.concat([Buffer.from('APPRAISEJS-PUBLISHING-RELEASE-V1\n'), manifest]),
      privateKey,
    )
    const inspect = installedLauncher =>
      inspectReleaseSignature(
        manifest,
        signature,
        publicKey.export({ type: 'spki', format: 'pem' }),
        { installedLauncher },
        dependencies,
      )
    assert.equal(inspect(first).status, 'verified')
    file('node_modules/.prisma/client/libquery_engine-fixture.so.node', 'changed engine')
    const changed = run()
    assert.notEqual(changed.sha256, first.sha256)
    assert.equal(inspect(changed).code, 'SIGNED_RELEASE_INPUTS_DRIFT')
    assert.equal(run({ NODE_PATH: root }).code, 'INSTALLED_LAUNCHER_RESOLUTION_OVERRIDES')
    trace('.next/server/app/page.js.nft.json', ['../../../.env', '../../../.git/config', '../../../../foreign'])
    assert.deepEqual(run(), {
      code: 'NEXT_TRACE_REFERENCES_UNREVIEWED_INPUTS',
      counts: { outside: 1, environment: 1, developmentMetadata: 1, fixtureOrLocalData: 0 },
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
