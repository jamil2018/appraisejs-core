import { createHash, X509Certificate } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { rootCertificates } from 'node:tls'
import { DIRECT_SESSION_POLICY } from '@/lib/engine-native/direct-session'
import { playwrightDirectHttpsTrustHash } from '@/lib/engine-native/playwright-direct-https'
import { nativeHttpsOwnedPolicy, nativeDirectHttpsPolicy } from '@/lib/engine-native/managed-policy-scope'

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

/** Only public root data is read; a direct worker never receives the target key.
 * Match the intersection of both worker trust-source constraints. */
export async function readDirectNativeHttpsTrust(file = process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE) {
  if (!file) return playwrightDirectHttpsTrustHash(rootCertificates)
  if (process.platform !== 'linux' || !path.isAbsolute(file) || file.length > 512 || (await realpath(file)) !== file)
    throw Error('Native direct HTTPS public root file is not admissible.')
  const directory = await lstat(path.dirname(file))
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    directory.uid !== process.getuid?.() ||
    directory.mode & 0o077
  )
    throw Error('Native direct HTTPS public root directory is not private.')
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await fd.stat()
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      stat.size < 1 ||
      stat.size > 65536
    )
      throw Error('Native direct HTTPS public root file is not admissible.')
    const bytes = await fd.readFile()
    if (!/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----$/.test(bytes.toString().trim()))
      throw Error('Native direct HTTPS requires one public root certificate.')
    const cert = new X509Certificate(bytes)
    if (
      !cert.ca ||
      !cert.verify(cert.publicKey) ||
      Date.now() < Date.parse(cert.validFrom) ||
      Date.now() > Date.parse(cert.validTo)
    )
      throw Error('Native direct HTTPS requires a currently valid public root certificate.')
    return playwrightDirectHttpsTrustHash([bytes])
  } finally {
    await fd.close()
  }
}
type ManagedTarget =
  | { origin: string; https: false; direct?: false }
  | { origin: string; https: true; trustHash: string; direct?: boolean; session?: boolean }

/** Explicit admin-configured origin; the Journey separately freezes the reviewed
 * environment, exact source and trust digest. No fallback to the owned relay. */
export function nativeDirectTargetOrigin(baseUrl: string) {
  const target = new URL(baseUrl)
  const configured = process.env.APPRAISE_NATIVE_DIRECT_HTTPS_ORIGIN
  const origin = configured ? new URL(configured) : null
  if (
    !origin ||
    origin.href !== origin.origin + '/' ||
    target.origin !== origin.origin ||
    process.platform !== 'linux' ||
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    !/^[a-z0-9.-]{1,253}$/.test(target.hostname) ||
    target.hostname.startsWith('.') ||
    target.hostname.endsWith('.') ||
    target.hostname.includes('..') ||
    target.hostname === 'localhost' ||
    (target.hostname === '127.0.0.1' &&
      (process.env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK !== '1' ||
        !target.port ||
        !process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE)) ||
    (target.hostname !== '127.0.0.1' && process.env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK === '1') ||
    [process.env.PORT ?? '3000', process.env.APPRAISE_MCP_PORT ?? '3010', process.env.E2E_PORT]
      .filter(Boolean)
      .includes(target.port || '443')
  )
    throw Error('Native direct HTTPS requires its exact configured anonymous target.')
  return target.origin
}

/** Scope is explicitly owned qualification only. Never turn this into a general remote TLS relay. */
export async function ownedNativeTargetScope(
  baseUrl: string,
  configured = process.env.APPRAISE_NATIVE_FIXTURE_ORIGIN,
): Promise<ManagedTarget> {
  const sessionPolicy = process.env.APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY
  if (
    sessionPolicy &&
    (sessionPolicy !== DIRECT_SESSION_POLICY ||
      process.env.APPRAISE_ENGINE_NATIVE_DIRECT_HTTPS_SESSION_QUALIFICATION !== '1' ||
      process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY !== nativeDirectHttpsPolicy)
  )
    throw Error('Distinct native direct session qualification is unavailable.')
  if (process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY) {
    if (
      process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY !== nativeDirectHttpsPolicy ||
      process.env.APPRAISE_ENGINE_NATIVE_MANAGED_DIRECT_HTTPS_QUALIFICATION !== '1' ||
      process.env.APPRAISE_NATIVE_HTTPS_POLICY ||
      process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY
    )
      throw Error('Native direct HTTPS mode is unavailable or conflicts with owned HTTPS mode.')
    return {
      origin: nativeDirectTargetOrigin(baseUrl),
      https: true,
      direct: true,
      ...(sessionPolicy ? { session: true } : {}),
      trustHash: await readDirectNativeHttpsTrust(),
    }
  }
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
