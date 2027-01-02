/** Disposable owned certificate fixture for physical HTTP/HTTPS credential
 * comparisons. Not included in generated native artifacts. */
import { createServer as createHttpServer, type RequestListener } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { createHash, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export async function seleniumCredentialTestTransport(ownedHttps: boolean, directoryOverride?: string) {
  const protocol = ownedHttps ? 'https:' : 'http:'
  const credentialMode = ownedHttps ? 'brokered-https-loopback-v1' : 'brokered-http-loopback-v1'
  const domScope = ownedHttps ? 'https-loopback-credential-dom-v1' : 'http-loopback-credential-dom-v1'
  const authScope = ownedHttps ? 'https-loopback-credential-auth-v1' : 'http-loopback-credential-auth-v1'
  if (!ownedHttps)
    return {
      protocol,
      credentialMode,
      domScope,
      authScope,
      trustHash: undefined,
      environment: {} as Record<string, string>,
      createServer: (listener: RequestListener) => createHttpServer(listener),
    }
  const directory = directoryOverride ?? process.env.APPRAISE_SE_OWNED_TLS_TEST_DIRECTORY
  if (process.platform !== 'linux' || !directory || !process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)
    throw Error('Actual managed owned HTTPS credential qualification requires isolated trusted fixture.')
  const cert = await readFile(path.join(directory, 'certificate.pem'))
  const key = await readFile(path.join(directory, 'private-key.pem'))
  const ca = await readFile(path.join(directory, 'ca.pem'))
  const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest()
  const trustHash =
    'sha256:' +
    digest(
      Buffer.concat([
        Buffer.from('appraise-native-https-trust-v1\n', 'utf8'),
        digest(new X509Certificate(ca).raw),
        digest(new X509Certificate(cert).raw),
      ]),
    ).toString('hex')
  return {
    protocol,
    credentialMode,
    domScope,
    authScope,
    trustHash,
    environment: {
      APPRAISE_NATIVE_HTTPS_POLICY: 'owned-loopback-ca-v1',
      APPRAISE_NATIVE_HTTPS_DIRECTORY: directory,
      APPRAISE_NATIVE_HTTPS_TRUST_HASH: trustHash,
    } as Record<string, string>,
    createServer: (listener: RequestListener) => createHttpsServer({ key, cert }, listener),
  }
}
