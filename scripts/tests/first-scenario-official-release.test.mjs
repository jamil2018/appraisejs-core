import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { measureInstalledDependencies } from '../first-scenario-review/installed-dependencies.mjs'
import {
  canonicalReleaseManifest,
  inspectOfficialRelease,
  inspectReleaseSignature,
} from '../first-scenario-review/official-release.mjs'

test('a fixture signature matches exact measured inputs and cannot satisfy official installer trust', () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'appraise-release-signature-'))
  try {
    const modules = join(root, 'node_modules')
    mkdirSync(modules)
    const dependency = join(modules, 'fixture.js')
    writeFileSync(dependency, 'export default 1')
    const dependencies = measureInstalledDependencies(root)
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const signer = publicKey.export({ type: 'spki', format: 'pem' })
    const keyId =
      'sha256:' +
      createHash('sha256')
        .update(publicKey.export({ type: 'spki', format: 'der' }))
        .digest('hex')
    const binding = { build: 'fixture-build', schema: 'fixture-schema', inventoryVersion: 3 }
    const manifest = { version: 1, purpose: 'appraisejs-publishing-release/v1', keyId, binding, dependencies }
    const buffer = text => Buffer.from(text)
    const signed = bytes => sign(null, Buffer.concat([buffer('APPRAISEJS-PUBLISHING-RELEASE-V1\n'), bytes]), privateKey)
    const bytes = buffer(canonicalReleaseManifest(manifest))
    const signature = signed(bytes)
    function compare(b, sig, key = signer, observed = binding, installed = dependencies) {
      return inspectReleaseSignature(b, sig, key, observed, installed).code
    }
    assert.equal(compare(bytes, signature), 'DETACHED_SIGNATURE_AND_MEASURED_INPUTS_MATCH')
    assert.equal(compare(bytes, Buffer.alloc(64)), 'RELEASE_SIGNATURE_INVALID')
    assert.equal(compare(bytes, Buffer.alloc(0)), 'RELEASE_SIGNATURE_INVALID')
    const wrong = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })
    assert.equal(compare(bytes, signature, wrong), 'RELEASE_SIGNATURE_INVALID')
    const changed = buffer(canonicalReleaseManifest({ ...manifest, keyId: 'other' }))
    assert.equal(compare(changed, signature), 'RELEASE_SIGNATURE_INVALID')
    assert.equal(compare(changed, signed(changed)), 'SIGNED_RELEASE_INPUTS_DRIFT')
    const nonCanonical = buffer(JSON.stringify(manifest, null, 2))
    assert.equal(compare(nonCanonical, signed(nonCanonical)), 'RELEASE_MANIFEST_NON_CANONICAL')
    const invalidUtf8 = Buffer.from(bytes)
    invalidUtf8[invalidUtf8.indexOf('fixture-build')] = 0xff
    assert.equal(compare(invalidUtf8, signed(invalidUtf8)), 'RELEASE_MANIFEST_NON_CANONICAL')
    for (const update of [{ build: 'old' }, { schema: 'old' }, { inventoryVersion: 2 }]) {
      assert.equal(compare(bytes, signature, signer, { ...binding, ...update }), 'SIGNED_RELEASE_INPUTS_DRIFT')
    }
    assert.equal(inspectOfficialRelease(bytes, signature, binding, root).status, 'unsupported')
    writeFileSync(dependency, 'export default 2')
    assert.equal(
      compare(bytes, signature, signer, binding, measureInstalledDependencies(root)),
      'SIGNED_RELEASE_INPUTS_DRIFT',
    )
    symlinkSync('/dev/null', join(modules, 'ambient'))
    assert.throws(() => measureInstalledDependencies(root), /outside approved roots/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
