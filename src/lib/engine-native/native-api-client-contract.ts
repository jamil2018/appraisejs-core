import { createHash } from 'node:crypto'
import { z } from 'zod'
import { validateNativeApiNetworkInputs } from './native-api-network-contracts'

const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/)
const ref = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/)
const kind = z.enum(['bearer', 'basic'])
const method = z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
const path = z
  .string()
  .regex(/^\/(?!\/)[A-Za-z0-9._~/-]{0,159}$/)
  .refine(value => !value.includes('//') && !value.split('/').some(s => s === '.' || s === '..'))
const requestScope = z
  .object({ method, path, queryJson: z.string().max(2048).default('{}') })
  .strict()
  .superRefine((value, context) => {
    try {
      validateNativeApiNetworkInputs('api.request.get', {
        path: value.path,
        queryJson: value.queryJson,
        responseName: 'safe',
      })
    } catch {
      context.addIssue({ code: 'custom', message: 'The reviewed API request scope has invalid path or query.' })
    }
  })
export const nativeApiClientResourceSchema = z
  .object({ name, identity: z.object({ ref, kind }).strict(), requests: z.array(requestScope).min(1).max(32) })
  .strict()
export const nativeApiClientResourceListSchema = z.array(nativeApiClientResourceSchema).min(1).max(4)
export type NativeApiClientResource = z.infer<typeof nativeApiClientResourceSchema>

export type ApiClientPreparationCase = {
  caseId: string
  apiClients?: NativeApiClientResource[]
  steps: Array<{
    stepId: string
    operationId: string
    inputs: Record<string, unknown>
    reviewedExtension?: boolean
    locatorMode?: 'strict' | 'journey'
  }>
  flow?: unknown
  sessions?: unknown
}
const requestId = (method: string, path: string, queryJson: string) => JSON.stringify([method, path, queryJson])
function apiIdentityRefs(cases: readonly ApiClientPreparationCase[]) {
  const byRef = new Map<string, 'bearer' | 'basic'>()
  for (const c of cases)
    for (const client of c.apiClients ?? []) {
      const { ref, kind } = client.identity
      const known = byRef.get(ref)
      if (known && known !== kind) throw Error('Conflicting reviewed API credential identity types.')
      byRef.set(ref, kind)
    }
  return [...byRef.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ref, kind]) => ({ ref, kind }))
}
export function validateNativeApiClientCases(cases: readonly ApiClientPreparationCase[]) {
  const use = cases.some(
    c =>
      c.apiClients !== undefined ||
      c.steps.some(
        s =>
          s.operationId.startsWith('api.request.') &&
          typeof s.inputs.clientRef === 'string' &&
          s.inputs.clientRef !== '',
      ),
  )
  if (!use) return false
  if (cases.length > 16 || cases.some(c => !c.apiClients || c.flow || c.sessions))
    throw Error('Credential-bound native API requires explicit resources in every flat API-only case.')
  apiIdentityRefs(cases)
  for (const c of cases) {
    const resources = nativeApiClientResourceListSchema.parse(c.apiClients)
    const byName = new Map(resources.map(r => [r.name, r]))
    if (byName.size !== resources.length) throw Error('Duplicate reviewed API client.')
    if (!c.steps[0]?.operationId.startsWith('api.request.'))
      throw Error('Credential-bound API case must start with an explicitly reviewed request.')
    const known = new Set<string>()
    const used = new Set<string>()
    for (const client of resources) {
      const ids = client.requests.map(r => requestId(r.method, r.path, r.queryJson))
      if (new Set(ids).size !== ids.length) throw Error('Duplicate reviewed API request scope.')
    }
    for (const step of c.steps) {
      if (step.reviewedExtension || step.locatorMode || !step.operationId.startsWith('api.'))
        throw Error('Credential-bound API admits no browser, custom, managed, capture or network-mock Action.')
      const parsed = validateNativeApiNetworkInputs(step.operationId, step.inputs) as Record<string, unknown>
      if (step.operationId.startsWith('api.request.')) {
        const client = typeof parsed.clientRef === 'string' ? byName.get(parsed.clientRef) : undefined
        const id = requestId(
          step.operationId.split('.').at(-1)!.toUpperCase(),
          String(parsed.path),
          String(parsed.queryJson),
        )
        if (!client || !client.requests.some(r => requestId(r.method, r.path, r.queryJson) === id))
          throw Error('Credential-bound API request is outside the exact reviewed client method/path/query.')
        used.add(client.name + ':' + id)
        if (known.has(String(parsed.responseName))) throw Error('Duplicate credential-bound API response name.')
        known.add(String(parsed.responseName))
      } else if (!known.has(String(parsed.responseName)))
        throw Error('Credential-bound API assertion requires a prior reviewed response.')
    }
    if (used.size !== resources.reduce((count, client) => count + client.requests.length, 0))
      throw Error('A reviewed API credential request scope is unused.')
  }
  return true
}

const clientManifestSchema = z
  .object({
    version: z.literal(1),
    scope: z.literal('owned-api-client-credentials-v1'),
    cases: z
      .array(
        z
          .object({
            caseId: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/),
            apiClients: nativeApiClientResourceListSchema,
          })
          .strict(),
      )
      .min(1)
      .max(16),
    identityRefs: z.array(z.object({ ref, kind }).strict()).min(1).max(64),
  })
  .strict()
export type NativeApiClientManifest = z.infer<typeof clientManifestSchema>
export const nativeApiClientManifestPath = 'native-api-client-manifest.json'
export function nativeApiClientManifest(cases: readonly ApiClientPreparationCase[]) {
  if (!validateNativeApiClientCases(cases)) throw Error('No explicit API client resource required.')
  return clientManifestSchema.parse({
    version: 1,
    scope: 'owned-api-client-credentials-v1',
    cases: cases.map(c => ({ caseId: c.caseId, apiClients: c.apiClients })),
    identityRefs: apiIdentityRefs(cases),
  })
}
export function readNativeApiClientManifest(files: readonly { path: string; source: string }[]) {
  const file = files.find(f => f.path === nativeApiClientManifestPath)
  if (!file) return undefined
  const manifest = clientManifestSchema.parse(JSON.parse(file.source))
  if (
    new Set(manifest.cases.map(c => c.caseId)).size !== manifest.cases.length ||
    manifest.cases.some(c => new Set(c.apiClients.map(client => client.name)).size !== c.apiClients.length) ||
    JSON.stringify(manifest.identityRefs) !==
      JSON.stringify(apiIdentityRefs(manifest.cases.map(c => ({ ...c, steps: [] }))))
  )
    throw Error('The native API client manifest is inconsistent.')
  return manifest
}
export function exactNativeApiClientTarget(value: string) {
  const target = new URL(value)
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    !target.port ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.pathname !== '/'
  )
    throw Error('Credential-bound native API currently requires an exact owned HTTP loopback fixture.')
  return target.href
}
const digest = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex')
export type ApiClientIdentityApprovalScope = { projectId: string; artifactHash: string; baseUrl: string }
export function apiClientIdentityApproval(scope: ApiClientIdentityApprovalScope, manifest: NativeApiClientManifest) {
  const value = {
    version: 1,
    scope: 'native-api-client-identity-approval-v1',
    projectId: scope.projectId,
    artifactHash: scope.artifactHash,
    baseUrl: exactNativeApiClientTarget(scope.baseUrl),
    manifestHash: digest(JSON.stringify(manifest)),
    refs: manifest.identityRefs,
  }
  return { value, hash: digest(JSON.stringify(value)) }
}
const bearer = z.string().regex(/^[A-Za-z0-9._~+/-]{8,4096}={0,2}$/)
const username = z.string().regex(/^[A-Za-z0-9._-]{3,128}$/)
const password = z.string().regex(/^[A-Za-z0-9._~+!@#$%&*()+=:/?-]{8,256}$/)
const value = z.discriminatedUnion('kind', [
  z.object({ ref, kind: z.literal('bearer'), token: bearer }).strict(),
  z.object({ ref, kind: z.literal('basic'), username, password }).strict(),
])
export const nativeApiClientGrantSchema = z
  .object({ approvalHash: z.string().regex(/^sha256:[a-f0-9]{64}$/), values: z.array(value).min(1).max(64) })
  .strict()
export type NativeApiClientGrant = z.infer<typeof nativeApiClientGrantSchema>
/** Caller obtains actual explicit approval; hash alone is not authority. Only
 * named exact private credentials are injected into the owned native worker. */
export function apiClientIdentityEnvironment(
  scope: ApiClientIdentityApprovalScope,
  manifest: NativeApiClientManifest,
  raw: NativeApiClientGrant,
) {
  const parsed = nativeApiClientGrantSchema.safeParse(raw)
  if (!parsed.success) throw Error('The exact reviewed API client credentials are unavailable.')
  const grant = parsed.data
  const refs = grant.values.map(v => ({ ref: v.ref, kind: v.kind })).sort((a, b) => a.ref.localeCompare(b.ref))
  if (
    grant.approvalHash !== apiClientIdentityApproval(scope, manifest).hash ||
    JSON.stringify(refs) !== JSON.stringify(manifest.identityRefs)
  )
    throw Error('Native API client identity approval does not match its exact reviewed artifact and target.')
  const env: Record<string, string> = {
    APPRAISE_NATIVE_API_CLIENT_APPROVED_REFS: JSON.stringify(manifest.identityRefs),
    APPRAISE_NATIVE_API_CLIENT_APPROVED_ORIGIN: new URL(exactNativeApiClientTarget(scope.baseUrl)).origin,
  }
  for (const item of grant.values) {
    const prefix = 'APPRAISE_NATIVE_API_CLIENT_' + item.ref
    if (item.kind === 'bearer') env[prefix + '_TOKEN'] = item.token
    else {
      env[prefix + '_USERNAME'] = item.username
      env[prefix + '_PASSWORD'] = item.password
    }
  }
  return env
}
