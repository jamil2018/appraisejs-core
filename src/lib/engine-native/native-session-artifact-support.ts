import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  nativeSessionResourceListSchema,
  sessionIdentityRefs,
  type SessionCaseForPreparation,
} from './native-session-contract'

const digest = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex')
const caseId = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const manifestSchema = z
  .object({
    version: z.literal(1),
    scope: z.literal('owned-http-session-resources-v1'),
    cases: z
      .array(z.object({ caseId, sessions: nativeSessionResourceListSchema }).strict())
      .min(1)
      .max(16),
    identityRefs: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/)).max(64),
  })
  .strict()
export type SessionResourceManifest = z.infer<typeof manifestSchema>
export const sessionManifestPath = 'native-session-manifest.json'
export function sessionManifest(cases: readonly SessionCaseForPreparation[]) {
  return manifestSchema.parse({
    version: 1,
    scope: 'owned-http-session-resources-v1',
    cases: cases.map(({ caseId, sessions }) => ({ caseId, sessions })),
    identityRefs: sessionIdentityRefs(cases),
  })
}
export function readSessionManifest(
  files: readonly { path: string; source: string }[],
): SessionResourceManifest | undefined {
  const file = files.find(f => f.path === sessionManifestPath)
  if (!file) return undefined
  const manifest = manifestSchema.parse(JSON.parse(file.source))
  const expectedRefs = [
    ...new Set(manifest.cases.flatMap(c => c.sessions.flatMap(s => (s.identity ? [s.identity.ref] : [])))),
  ].sort()
  if (
    JSON.stringify(expectedRefs) !== JSON.stringify(manifest.identityRefs) ||
    new Set(manifest.cases.map(c => c.caseId)).size !== manifest.cases.length ||
    manifest.cases.some(c => new Set(c.sessions.map(s => s.name)).size !== c.sessions.length)
  )
    throw Error('Native session manifest scope mismatch.')
  return manifest
}

export function exactSessionTarget(value: string) {
  const target = new URL(value)
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    !target.port ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw Error('Native session resources require their exact reviewed owned HTTP fixture.')
  return target.href
}

export function sessionApprovedTargetEnvironment(baseUrl: string): Record<string, string> {
  const canonical = exactSessionTarget(baseUrl)
  return {
    APPRAISE_NATIVE_SESSION_APPROVED_ORIGIN: new URL(canonical).origin,
    APPRAISE_NATIVE_SESSION_APPROVED_TARGET: canonical,
  }
}

export type SessionIdentityApprovalScope = {
  projectId: string
  artifactHash: string
  baseUrl: string
}
/** An approval receipt binds the explicit authorized identity reference list
 * to one exact retained artifact/project/target, not an ambient setting.
 * The calling UI must obtain user approval; this pure hash is not an authority.
 */
export function sessionIdentityApproval(scope: SessionIdentityApprovalScope, manifest: SessionResourceManifest) {
  const value = {
    version: 1,
    scope: 'native-session-identity-approval-v1',
    projectId: scope.projectId,
    artifactHash: scope.artifactHash,
    baseUrl: exactSessionTarget(scope.baseUrl),
    manifestHash: digest(JSON.stringify(manifest)),
    refs: manifest.identityRefs,
  }
  return { value, hash: digest(JSON.stringify(value)) }
}
const secret = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    value =>
      ![...value].some(ch => {
        const n = ch.codePointAt(0)!
        return n < 32 || n === 127 || (n >= 0xe000 && n <= 0xf8ff) || n > 0xffff
      }),
  )
export type ApprovedSessionIdentity = { ref: string; username: string; password: string }
export const nativeSessionIdentityGrantSchema = z
  .object({
    approvalHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    values: z
      .array(z.object({ ref: z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/), username: secret, password: secret }).strict())
      .max(64),
  })
  .strict()
export type NativeSessionIdentityGrant = {
  approvalHash: string
  /** Values resolve in the owning app after the exact reference approval. */
  values: ApprovedSessionIdentity[]
}
/** The launch boundary must never forward all parent process environment values.
 * Only exact reviewed references receive matching values; no value appears in
 * artifact, receipt, argv, error text or report. Failure errors are generic.
 */
export function sessionIdentityEnvironment(
  scope: SessionIdentityApprovalScope,
  manifest: SessionResourceManifest,
  grant: NativeSessionIdentityGrant,
) {
  if (
    grant.approvalHash !== sessionIdentityApproval(scope, manifest).hash ||
    grant.values.length !== manifest.identityRefs.length ||
    new Set(grant.values.map(v => v.ref)).size !== grant.values.length ||
    JSON.stringify(grant.values.map(v => v.ref).sort()) !== JSON.stringify(manifest.identityRefs)
  )
    throw Error('Native session identity approval does not match its exact reviewed artifact.')
  const result: Record<string, string> = {
    ...sessionApprovedTargetEnvironment(scope.baseUrl),
    APPRAISE_NATIVE_SESSION_APPROVED_REFS: JSON.stringify(manifest.identityRefs),
  }
  for (const binding of grant.values) {
    if (!secret.safeParse(binding.username).success || !secret.safeParse(binding.password).success)
      throw Error('Native session identity is unavailable.')
    result['APPRAISE_NATIVE_IDENTITY_' + binding.ref + '_USERNAME'] = binding.username
    result['APPRAISE_NATIVE_IDENTITY_' + binding.ref + '_PASSWORD'] = binding.password
  }
  return result
}
