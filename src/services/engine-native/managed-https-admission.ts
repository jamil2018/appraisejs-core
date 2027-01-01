import { createHash, X509Certificate } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { nativeHttpsOwnedPolicy } from '@/lib/engine-native/managed-policy-scope'

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest()
/** Public CA and leaf DER fingerprints only; no private key bytes or path enter consent/evidence. */
export function ownedNativeTrustHash(ca: Buffer, leaf: Buffer) {
  return (
    'sha256:' +
    createHash('sha256')
      .update('appraise-native-https-trust-v1\n', 'utf8')
      .update(digest(new X509Certificate(ca).raw))
      .update(digest(new X509Certificate(leaf).raw))
      .digest('hex')
  )
}
/** Runtime no-follow exact fixture trust. Engine transport independently verifies this digest again. */
export async function readOwnedNativeHttpsTrust(directory: string) {
  const dir = path.resolve(directory)
  const info = await lstat(dir)
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (info.mode & 0o777) !== 0o700 ||
    info.uid !== process.getuid?.() ||
    (await realpath(dir)) !== dir
  )
    throw Error('Owned native HTTPS trust directory is not private.')
  const cert = async (name: string) => {
    const fd = await open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await fd.stat()
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.uid !== process.getuid?.() ||
        (info.mode & 0o777) !== 0o600 ||
        info.size < 1 ||
        info.size > 65536
      )
        throw Error('Owned native HTTPS certificate is not a private regular file.')
      return await fd.readFile()
    } finally {
      await fd.close()
    }
  }
  return ownedNativeTrustHash(await cert('ca.pem'), await cert('certificate.pem'))
}

/** Scope is explicitly owned qualification only. Never turn this into a general remote TLS relay. */
export async function ownedNativeTargetScope(baseUrl: string, configured = process.env.APPRAISE_NATIVE_FIXTURE_ORIGIN) {
  const target = new URL(baseUrl)
  const configuredUrl = configured ? new URL(configured) : null
  if (
    !configuredUrl ||
    configuredUrl.href !== configuredUrl.origin + '/' ||
    process.platform === 'win32' ||
    target.hostname !== '127.0.0.1' ||
    target.origin !== configuredUrl.origin ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    [process.env.PORT ?? '3000', process.env.APPRAISE_MCP_PORT ?? '3010', process.env.E2E_PORT]
      .filter(Boolean)
      .includes(target.port || (target.protocol === 'https:' ? '443' : '80')) ||
    !['http:', 'https:'].includes(target.protocol)
  )
    throw Error('Native managed execution requires the exact owned fixture origin.')
  if (target.protocol === 'http:') return { origin: target.origin, https: false as const }
  const directory = process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY
  if (
    process.env.APPRAISE_ENGINE_NATIVE_MANAGED_HTTPS_QUALIFICATION !== '1' ||
    process.env.APPRAISE_NATIVE_HTTPS_POLICY !== nativeHttpsOwnedPolicy ||
    !directory
  )
    throw Error('Owned native HTTPS qualification is not enabled.')
  return { origin: target.origin, https: true as const, trustHash: await readOwnedNativeHttpsTrust(directory) }
}
