import { createHash } from 'node:crypto'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'

export const independentNativeTargetScope = 'portable-independent-reviewed-target-v1'
const review = z
  .object({
    version: z.literal(1),
    projectId: z.string().min(1).max(200),
    environmentId: z.string().min(1).max(200),
    scopeVersion: z.number().int().nonnegative(),
    baseUrl: z.string().max(2048),
    engine: z.enum(['playwright', 'selenium']),
    artifactHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    allowDataChanges: z.literal(true).optional(),
  })
  .strict()
export type IndependentNativeTargetReview = z.infer<typeof review>

/** Ordinary independent tests use the standard selected engine, not the
 * managed Journey wire guard. The user's exact anonymous environment is bound
 * separately from the portable executable bytes. */
export function independentNativeTargetUrl(value: string, checkCoordinator = false) {
  const target = new URL(value)
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw Error('Select one HTTP(S) environment without credentials, query, or fragment.')
  // The local coordinator is never a reviewed target. Other local test apps use
  // different ports, as they do for ordinary authored runs.
  const host = target.hostname.toLowerCase().replace(/\.$/, '')
  const local =
    /^(127\.|\[::ffff:7f)/.test(host) ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    ['[::1]', '0.0.0.0', '[::]'].includes(host)
  const ports = [process.env.PORT ?? '3000', process.env.APPRAISE_MCP_PORT ?? '3010', process.env.E2E_PORT].filter(
    Boolean,
  )
  if (checkCoordinator && local && ports.includes(target.port || (target.protocol === 'https:' ? '443' : '80')))
    throw Error('The AppraiseJS coordinator is not a test environment.')
  return target.href
}
export function makeIndependentNativeTargetReview(input: IndependentNativeTargetReview) {
  const value = review.parse(input)
  if (independentNativeTargetUrl(value.baseUrl) !== value.baseUrl) throw Error('Native target URL is not canonical.')
  const json = canonicalContractJson(value)
  return { value, json, hash: 'sha256:' + createHash('sha256').update(json).digest('hex') }
}
export function readIndependentNativeTargetReview(json: string, expectedHash: string) {
  const sealed = makeIndependentNativeTargetReview(review.parse(JSON.parse(json)))
  if (sealed.json !== json || sealed.hash !== expectedHash) throw Error('Native target review changed.')
  return sealed.value
}
