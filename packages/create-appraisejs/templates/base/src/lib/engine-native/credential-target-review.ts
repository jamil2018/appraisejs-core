import { createHash } from 'node:crypto'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import type { NativeEngine } from './artifact'

/** Binds the displayed native source to the private credential reference's environment version.
 * The reference name/value are never included in browser-facing data. */
export function credentialTargetReview(input: {
  projectId: string
  environmentId: string
  scopeVersion: number
  baseUrl: string
  engine: NativeEngine
  artifactHash: string
}) {
  const url = new URL(input.baseUrl)
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('Credential review requires the exact owned loopback environment.')
  const baseUrl = url.href
  const hash =
    'sha256:' +
    createHash('sha256')
      .update(
        canonicalContractJson({
          version: 'appraise.native-credential-target/v1',
          ...input,
          baseUrl,
        }),
      )
      .digest('hex')
  return { hash, baseUrl, scopeVersion: input.scopeVersion }
}
