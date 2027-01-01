import { nativeSessionResourceListSchema, validateNativeSessionCases } from './native-session-contract'
import { readSessionManifest, sessionManifest } from './native-session-artifact-support'
import {
  prepareNativeFlow,
  nativeScenarioFlowSchema,
  nativeVisualGroupsSchema,
  nativeFlowEvidenceSchema,
} from './native-scenario-flow'
import {
  nativeApiClientResourceListSchema,
  validateNativeApiClientCases,
  readNativeApiClientManifest,
  nativeApiClientManifest,
} from './native-api-client-contract'
import {
  isNativeCredentialLoginActionSequence,
  nativeCredentialLoginPath,
  hasNativeCredentialLoginSource,
} from './credential-login-scope'
import { isSingleClickPermissionJourney } from './journey-passive-operations'
import { createHash } from 'node:crypto'
import {
  nativeFixtureBinding,
  nativeFixtureReferences,
  nativeFixtureReference,
  orderNativeFixtures,
} from './native-fixtures'
import { z } from 'zod'
import { stepDefinitionSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

export type NativeEngine = 'playwright' | 'selenium'
/** Explicit preparation version: old sealed source remains readable; new code is a reviewable successor. */
export const ENGINE_NATIVE_COMPILER_REVISION = 'native-v20-advanced-native-actions'
const engineSchema = z.enum(['playwright', 'selenium'])
const opaque = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/)
const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const actionSchema = z.object({ id: opaque, version: opaque, definitionHash: hash }).strict()
const valueSchema = z.union([
  z.string().max(20000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(20000)).max(200),
])
const stepSchema = z
  .object({
    stepId: opaque,
    operationId: opaque,
    version: z.literal('1'),
    locatorMode: z.enum(['strict', 'journey']).optional(),
    reviewedExtension: z.literal(true).optional(),
    inputs: z.record(z.string(), valueSchema),
    action: actionSchema,
  })
  .strict()
const caseSchema = z
  .object({
    caseId: opaque,
    scenarioRevisionId: opaque,
    title: z.string().min(1).max(2000),
    sessions: nativeSessionResourceListSchema.optional(),
    apiClients: nativeApiClientResourceListSchema.optional(),
    steps: z.array(stepSchema).min(1).max(128),
    flow: nativeScenarioFlowSchema.optional(),
    visualGroups: nativeVisualGroupsSchema.optional(),
  })
  .strict()
const reviewedExtensionSchema = z
  .object({
    engine: engineSchema,
    action: actionSchema,
    definition: stepDefinitionSchema,
    source: z.string().max(2 * 1024 * 1024),
    compiledSource: z.string().max(2 * 1024 * 1024),
    sourceHash: hash,
    compiledHash: hash,
    artifactHash: hash,
    exportName: opaque,
    locatorBindings: z.record(z.string(), z.string().max(2000)),
  })
  .strict()
export const engineNativePlanSchema = z
  .object({
    cases: z.array(caseSchema).min(1).max(50),
    compilerRevision: opaque.optional(),
    permissionMode: z.literal('per-request-v1').optional(),
    credentialSubmissionPath: z.literal(nativeCredentialLoginPath).optional(),
    changesData: z.boolean().optional(),
    reviewedExtensions: z.array(reviewedExtensionSchema).max(128).optional(),
    fixtures: z.array(nativeFixtureBinding).max(16).optional(),
  })
  .strict()
  .refine(
    plan =>
      !plan.permissionMode ||
      (!plan.cases.some(c => c.flow !== undefined) &&
        plan.changesData === true &&
        !plan.reviewedExtensions?.length &&
        plan.cases.length === 1 &&
        (plan.credentialSubmissionPath
          ? isNativeCredentialLoginActionSequence(
              plan.cases[0].steps.map(s => s.operationId),
              'selenium',
            )
          : isSingleClickPermissionJourney(plan.cases[0].steps.map(s => s.operationId)))),
    'Native permission preparation requires one exact reviewed activation.',
  )
  .refine(
    plan => !plan.credentialSubmissionPath || plan.permissionMode === 'per-request-v1',
    'Native credential submission requires exact request permission.',
  )
export type EngineNativePlan = z.infer<typeof engineNativePlanSchema>
export type ReviewedNativeExtension = z.infer<typeof reviewedExtensionSchema>

const portablePath = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine(p => p.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..'))
const fileSchema = z.object({ path: portablePath, source: z.string().max(6 * 1024 * 1024) }).strict()
const stepMappingSchema = z
  .object({
    caseId: opaque,
    scenarioRevisionId: opaque,
    stepId: opaque,
    action: actionSchema,
  })
  .strict()
const generatedArtifactSchema = z
  .object({
    engine: engineSchema,
    files: z.array(fileSchema).min(1).max(512),
    stepMappings: z.array(stepMappingSchema).min(1).max(6400),
    entrypoint: z.array(z.string().max(240)).min(2).max(64),
    // The engine compiler's own digest is diagnostic; the common sealing code
    // independently hashes the reviewed bytes and complete identity.
    sourceHash: z.string().min(1).max(256),
  })
  .strict()
export type GeneratedNativeArtifact = z.infer<typeof generatedArtifactSchema>

const digest = (data: string | Buffer) => 'sha256:' + createHash('sha256').update(data).digest('hex')
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return '{' + entries.map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}'
  }
  return JSON.stringify(value)
}
const artifactSchema = z
  .object({
    version: z.literal(1),
    projectId: opaque,
    engine: engineSchema,
    planHash: hash,
    executableHash: hash,
    cases: z
      .array(
        z
          .object({
            caseId: opaque,
            scenarioRevisionId: opaque,
            title: z.string().min(1).max(2000).optional(),
            flow: nativeFlowEvidenceSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    stepMappings: z.array(stepMappingSchema).min(1).max(6400),
    entrypoint: z.array(z.string().max(240)).min(2).max(64),
    extensions: z
      .array(
        z.object({ id: opaque, version: opaque, artifactHash: hash, sourceHash: hash, compiledHash: hash }).strict(),
      )
      .max(128)
      .optional(),
    files: z
      .array(fileSchema.extend({ hash, size: z.number().int().nonnegative() }))
      .min(1)
      .max(512),
  })
  .strict()
export type NativeArtifact = z.infer<typeof artifactSchema>
export type SealedNativeArtifact = { artifact: NativeArtifact; artifactHash: string }

function assertUnique(values: string[], message: string) {
  if (new Set(values).size !== values.length) throw new Error(message)
}
function assertFileList(engine: NativeEngine, files: { path: string; source: string }[], entrypoint: string[]) {
  assertUnique(
    files.map(f => f.path.toLowerCase()),
    'Duplicate or case-conflicting executable paths.',
  )
  let total = 0
  for (const f of files) {
    if (f.path !== 'native-fixtures.json' && f.source.length > 2 * 1024 * 1024)
      throw Error('Native source file exceeds the limit.')
    if (f.path.split('/').some(part => part === 'node_modules' || part === '.git'))
      throw new Error('Executable source cannot contain dependency or repository metadata directories.')
    const bytes = Buffer.from(f.source, 'utf8')
    if (bytes.toString('utf8') !== f.source) throw new Error('Executable file is not lossless UTF-8.')
    total += bytes.byteLength
  }
  if (total > 20 * 1024 * 1024) throw new Error('Executable source tree exceeds the limit.')
  const packageFile = files.find(f => f.path === 'package.json')
  const lockfile = files.find(f => f.path === 'package-lock.json')
  if (!packageFile || !lockfile) throw new Error('Native artifact needs a package manifest and lockfile.')
  const pkg = JSON.parse(packageFile.source)
  const lock = JSON.parse(lockfile.source)
  const declared = { ...pkg.dependencies, ...pkg.devDependencies }
  const wanted = engine === 'playwright' ? '@playwright/test' : 'selenium-webdriver'
  const excluded = engine === 'playwright' ? 'selenium-webdriver' : '@playwright/test'
  if (
    !declared[wanted] ||
    declared[excluded] ||
    declared['@cucumber/cucumber'] ||
    lock.packages?.['node_modules/' + excluded] ||
    lock.packages?.['node_modules/@cucumber/cucumber']
  )
    throw new Error('Artifact must be native to exactly its declared engine.')
  if (
    !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(declared[wanted]) ||
    lock.packages?.['node_modules/' + wanted]?.version !== declared[wanted]
  )
    throw new Error('The selected native engine dependency must be pinned in the lockfile.')
  if (engine === 'selenium' && (declared.playwright || lock.packages?.['node_modules/playwright']))
    throw new Error('Selenium artifact cannot depend on Playwright.')
  const logical = engine === 'playwright' ? ['playwright', 'test'] : ['node', '--test']
  if (entrypoint[0] !== logical[0] || entrypoint[1] !== logical[1])
    throw new Error('Native entry point does not match the selected engine.')
  // Explanatory logical runner arguments, not an arbitrary executable or shell.
  // Every additional token must name a retained source file, or the config switch.
  const sourcePaths = new Set(files.map(f => f.path))
  for (const arg of entrypoint.slice(2)) {
    if (engine === 'selenium' && arg === '--test-concurrency=1') continue
    const file = arg.startsWith('--config=')
      ? arg.slice('--config='.length)
      : arg === '--test-reporter=./reporter.cjs' && engine === 'selenium'
        ? 'reporter.cjs'
        : arg
    if (arg !== '--config' && !sourcePaths.has(file))
      throw new Error('Native entry point refers to an unknown executable file or option.')
  }
}
function executableHash(files: { path: string; hash: string; size: number }[]) {
  return digest(canonical(files.map(({ path, hash, size }) => ({ path, hash, size }))))
}

/** Policy-capable prepared native source only. Older standalone artifacts never
 * silently gain managed browser permission just by receiving an environment flag. */
/** Identify the exact engine-specific protected emitter and reporter, never ambient credentials. */
export function hasNativeCredentialProtection(artifact: Pick<NativeArtifact, 'engine' | 'files'>) {
  const file = (path: string) => artifact.files.find(f => f.path === path)?.source ?? ''
  return artifact.engine === 'playwright'
    ? file('actions.cjs').includes('// appraise-native-managed-credential-broker: v1') &&
        Boolean(file('credential-reporter.cjs'))
    : file('actions.cjs').includes('// appraise-native-credential-custody: v1') &&
        file('reporter.cjs').includes('Credential-protected native action or runner error.')
}

export function hasManagedNativePolicy(artifact: NativeArtifact) {
  const file = artifact.files.find(f => f.path === 'managed-policy.cjs')
  if (!file) return false
  if (artifact.engine === 'playwright') {
    return (
      file.source.includes('appraise-native-policy: http-loopback-origin-method-v1') &&
      artifact.files.some(f => f.path === 'playwright-fixtures.cjs' && f.source.includes('managed-policy.cjs'))
    )
  }
  return (
    file.source.includes('APPRAISE_NATIVE_SELENIUM_POLICY_V1') &&
    artifact.files.some(f => f.path.startsWith('tests/') && f.source.includes('managed-policy.cjs'))
  )
}
export function hashReviewedNativePlan(engine: NativeEngine, plan: EngineNativePlan) {
  return digest(canonical({ engine, plan: engineNativePlanSchema.parse(plan) }))
}

export function sealNativeArtifact(input: {
  projectId: string
  engine: NativeEngine
  plan: EngineNativePlan
  generated: GeneratedNativeArtifact
}): SealedNativeArtifact {
  const projectId = opaque.parse(input.projectId)
  const engine = engineSchema.parse(input.engine)
  const plan = engineNativePlanSchema.parse(input.plan)
  const generated = generatedArtifactSchema.parse(input.generated)
  const hasSessions = validateNativeSessionCases(plan.cases)
  const sessionResourceManifest = readSessionManifest(generated.files)
  if (hasSessions) {
    if (
      !sessionResourceManifest ||
      plan.changesData !== true ||
      plan.permissionMode ||
      plan.credentialSubmissionPath ||
      plan.reviewedExtensions?.length ||
      canonical(sessionResourceManifest) !== canonical(sessionManifest(plan.cases))
    )
      throw Error('Generated native session resource scope differs from the reviewed plan.')
  } else if (sessionResourceManifest) throw Error('Unexpected native session resource manifest.')
  const hasApiClients = validateNativeApiClientCases(plan.cases)
  const apiClientManifest = readNativeApiClientManifest(generated.files)
  if (hasApiClients) {
    if (
      !apiClientManifest ||
      hasSessions ||
      plan.changesData !== true ||
      plan.permissionMode ||
      plan.credentialSubmissionPath ||
      plan.reviewedExtensions?.length ||
      plan.fixtures?.length ||
      canonical(apiClientManifest) !== canonical(nativeApiClientManifest(plan.cases))
    )
      throw Error('Generated native API client scope differs from the reviewed plan.')
  } else if (apiClientManifest) throw Error('Unexpected native API client manifest.')
  if (engine !== generated.engine) throw new Error('Generated engine differs from the project engine.')
  if (plan.credentialSubmissionPath && (engine !== 'selenium' || !hasNativeCredentialLoginSource(generated)))
    throw Error('Native credential submission source does not match its reviewed scope.')
  assertUnique(
    plan.cases.map(c => c.caseId),
    'Repeated case IDs in reviewed test plan.',
  )
  for (const c of plan.cases)
    assertUnique(
      c.steps.map(s => s.stepId),
      'Repeated step IDs within a case.',
    )
  const expandedCases = plan.cases.map(c => ({ ...c, prepared: prepareNativeFlow(c) }))
  const mapping = expandedCases.flatMap(({ caseId, scenarioRevisionId, prepared }) =>
    prepared.steps.map(({ stepId, action }) => ({ caseId, scenarioRevisionId, stepId, action })),
  )
  if (canonical(mapping) !== canonical(generated.stepMappings))
    throw new Error('Generated source mappings differ from the reviewed Action identities or order.')
  const custom = plan.reviewedExtensions ?? []
  if (custom.some(e => e.engine !== engine))
    throw new Error('Reviewed native extension engine differs from the project engine.')
  const customSteps = plan.cases.flatMap(c => c.steps.filter(s => s.reviewedExtension))
  const lookup = new Map(custom.map(e => [canonical(e.action), e]))
  if (
    lookup.size !== custom.length ||
    customSteps.some(s => !lookup.has(canonical(s.action))) ||
    custom.some(e => !customSteps.some(s => canonical(s.action) === canonical(e.action)))
  )
    throw new Error('Native extension references do not match the reviewed step plan.')
  const extensions = custom.map(e => {
    const binding = e.definition.execution
    if (
      binding.kind !== 'reviewed-extension' ||
      binding.sourceHash !== e.sourceHash ||
      binding.compiledHash !== e.compiledHash ||
      binding.exportName !== e.exportName
    )
      throw new Error('Native extension does not match its reviewed definition.')
    if (
      !generated.files.some(f => f.path.startsWith('extensions/') && f.path.endsWith('.ts') && f.source === e.source) ||
      !generated.files.some(
        f => f.path.startsWith('extensions/') && f.path.endsWith('.mjs') && f.source === e.compiledSource,
      )
    )
      throw new Error('Native extension source or compiled bytes differ from the reviewed Action.')
    return {
      id: binding.extensionId,
      version: binding.extensionVersion,
      artifactHash: e.artifactHash,
      sourceHash: e.sourceHash,
      compiledHash: e.compiledHash,
    }
  })
  // The approved fixture packets are part of the reviewed source, not an ambient file lookup at runtime or export.
  const bindings = orderNativeFixtures(plan.fixtures ?? [])
  const expectedRefs = nativeFixtureReferences(plan.cases.flatMap(c => c.steps))
    .map(ref => nativeFixtureReference(ref.name, ref.sha256))
    .sort()
  const actualRefs = bindings.map(f => nativeFixtureReference(f.name, f.sha256)).sort()
  if (canonical(expectedRefs) !== canonical(actualRefs))
    throw Error('Native fixture bindings do not match the reviewed upload Actions.')
  const fixtureManifest = generated.files.find(f => f.path === 'native-fixtures.json')
  if (
    bindings.length
      ? !fixtureManifest || canonical(JSON.parse(fixtureManifest.source)) !== canonical(bindings)
      : !!fixtureManifest
  )
    throw Error('Generated native fixture manifest differs from the reviewed input bytes.')
  assertFileList(engine, generated.files, generated.entrypoint)
  const files = [...generated.files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(f => ({ ...f, hash: digest(Buffer.from(f.source, 'utf8')), size: Buffer.byteLength(f.source) }))
  const artifact: NativeArtifact = artifactSchema.parse({
    version: 1,
    projectId,
    engine,
    planHash: hashReviewedNativePlan(engine, plan),
    executableHash: executableHash(files),
    cases: expandedCases.map(({ caseId, scenarioRevisionId, title, prepared }) => ({
      caseId,
      scenarioRevisionId,
      ...(plan.cases.length > 1 ? { title } : {}),
      ...(prepared.evidence ? { flow: prepared.evidence } : {}),
    })),
    stepMappings: mapping,
    entrypoint: generated.entrypoint,
    ...(extensions.length ? { extensions } : {}),
    files,
  })
  return { artifact, artifactHash: digest(canonical(artifact)) }
}

/** Run and Export call the same reader; no code generator or mutable project source is loaded here. */
export function readNativeArtifact(input: {
  projectId: string
  engine: NativeEngine
  artifactJson: string
  artifactHash: string
}): SealedNativeArtifact {
  const artifact = artifactSchema.parse(JSON.parse(input.artifactJson))
  const artifactHash = hash.parse(input.artifactHash)
  if (
    artifact.projectId !== input.projectId ||
    artifact.engine !== input.engine ||
    digest(canonical(artifact)) !== artifactHash ||
    artifact.files.some(
      f => digest(Buffer.from(f.source, 'utf8')) !== f.hash || Buffer.byteLength(f.source) !== f.size,
    ) ||
    executableHash(artifact.files) !== artifact.executableHash
  )
    throw new Error('Retained native artifact identity or bytes changed.')
  assertFileList(artifact.engine, artifact.files, artifact.entrypoint)
  return { artifact, artifactHash }
}

export function nativeArtifactJson(sealed: SealedNativeArtifact) {
  return canonical(sealed.artifact)
}

/** Identical executable files for managed storage and portable export. */
export function nativeArtifactFiles(input: Parameters<typeof readNativeArtifact>[0]) {
  const { artifact } = readNativeArtifact(input)
  return artifact.files.map(({ path, source, hash }) => ({ path, bytes: Buffer.from(source, 'utf8'), hash }))
}
