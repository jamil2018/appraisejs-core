import { createHash, createPublicKey, verify } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { measureInstalledDependencies } from './installed-dependencies.mjs'

const signingContext = Buffer.from('APPRAISEJS-PUBLISHING-RELEASE-V1\n')
const anchorPath = '/etc/appraisejs/release-trust.json'
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const refused = code => ({ status: 'unsupported', code })

export function canonicalReleaseManifest(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalReleaseManifest).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map(key => JSON.stringify(key) + ':' + canonicalReleaseManifest(value[key]))
        .join(',') +
      '}'
    )
  }
  return JSON.stringify(value)
}

// This primitive compares a detached signature. A caller-selected key can only produce a diagnostic.
export function inspectReleaseSignature(bytes, signature, keyPem, expectedBinding, expectedDependencies) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 65536 || !Buffer.isBuffer(signature) || signature.length !== 64)
    return refused('RELEASE_SIGNATURE_INVALID')
  try {
    const key = createPublicKey(keyPem)
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.concat([signingContext, bytes]), key, signature))
      return refused('RELEASE_SIGNATURE_INVALID')
    const decoded = JSON.parse(bytes.toString('utf8'))
    if (!Buffer.from(canonicalReleaseManifest(decoded), 'utf8').equals(bytes))
      return refused('RELEASE_MANIFEST_NON_CANONICAL')
    const fingerprints =
      expectedDependencies &&
      /^[a-f0-9]{64}$/u.test(expectedDependencies.sha256) &&
      Number.isSafeInteger(expectedDependencies.fileCount) &&
      expectedDependencies.fileCount > 0
    if (
      !expectedBinding ||
      !fingerprints ||
      !isDeepStrictEqual(decoded, {
        version: 1,
        purpose: 'appraisejs-publishing-release/v1',
        keyId: hash(key.export({ type: 'spki', format: 'der' })),
        binding: expectedBinding,
        dependencies: expectedDependencies,
      })
    )
      return refused('SIGNED_RELEASE_INPUTS_DRIFT')
    return { status: 'verified', code: 'DETACHED_SIGNATURE_AND_MEASURED_INPUTS_MATCH' }
  } catch {
    return refused('RELEASE_SIGNATURE_OR_MANIFEST_UNREADABLE')
  }
}

function readInstallerPublicKey() {
  if (process.platform !== 'linux') throw new Error('Installer trust storage is not qualified on this platform')
  let current = '/'
  for (const component of dirname(anchorPath).split('/').filter(Boolean)) {
    current = join(/* turbopackIgnore: true */ current, component)
    const info = lstatSync(current)
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw new Error('Installer trust directory is unqualified')
  }
  const fd = openSync(anchorPath, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const status = fstatSync(fd)
    if (!status.isFile() || status.uid !== 0 || status.mode & 0o022 || status.size > 16384)
      throw new Error('Installer trust file is unqualified')
    const bytes = Buffer.alloc(status.size)
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length || fstatSync(fd).size !== status.size)
      throw new Error('Installer trust file changed during read')
    const anchor = JSON.parse(bytes.toString('utf8'))
    if (
      !isDeepStrictEqual(Object.keys(anchor).sort(), ['publicKeyPem', 'version']) ||
      anchor.version !== 1 ||
      typeof anchor.publicKeyPem !== 'string' ||
      !anchor.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')
    )
      throw new Error('Invalid installer anchor')
    return anchor.publicKeyPem
  } finally {
    closeSync(fd)
  }
}

export function inspectOfficialInstallerAnchor() {
  try {
    readInstallerPublicKey()
    return { status: 'available' }
  } catch {
    return refused('OFFICIAL_INSTALLER_TRUST_UNAVAILABLE')
  }
}

export function inspectOfficialRelease(bytes, signature, binding, installRoot) {
  let key
  try {
    key = readInstallerPublicKey()
  } catch {
    return refused('OFFICIAL_INSTALLER_TRUST_UNAVAILABLE')
  }
  if (!binding) return refused('SIGNED_RELEASE_INPUTS_DRIFT')
  let dependencies
  try {
    dependencies = measureInstalledDependencies(installRoot)
  } catch {
    return refused('INSTALLED_DEPENDENCY_CLOSURE_UNAVAILABLE')
  }
  const result = inspectReleaseSignature(bytes, signature, key, binding, dependencies)
  return result.status === 'verified' ? { status: 'verified', code: 'OFFICIAL_SIGNED_RELEASE_INPUTS_MATCH' } : result
}
