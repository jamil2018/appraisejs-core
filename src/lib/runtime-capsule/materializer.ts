import { hasNativeScenarioBindings } from '@/lib/engine-native/native-scenario-bindings'
import { readPreparedSavedLocators, type FrozenSavedLocator } from '@/lib/quality-journey/saved-locator-snapshot'
import { compileFrozenJourney, isNativePilotEnvironment } from './journey-native-plan'
import { sealNativeExecution } from './native-execution-receipt'
import type { Prisma, PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ServiceError } from '@/services/shared/errors'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { locatorStepNames, nameLocatorsInText } from '@/lib/locator-step-text'
import { frozenEnvironmentSnapshot, runtimeEnvironmentFromFrozenPacket } from './frozen-environment-snapshot'
import { compiledCustomExtensionSchema } from '@/lib/validation-ast/custom-extension-compiler'
import {
  canonicalRuntimeCapsuleJson,
  hashRuntimeCapsuleBytes,
  hashRuntimeCapsuleValue,
  runtimeCapsuleManifestSchema,
  type RuntimeCapsuleManifest,
} from './contracts'
import { canonicalCapsuleCommandReceipt, hashCapsuleCommandReceipt } from './command-receipt-contract'
import { sealCapsuleCommandReceipt } from './command-receipt-sealer'
import { RuntimeCapsuleLeaseRepository } from './lease-repository'
import { RuntimeCapsuleBlobRepository, RuntimeCapsuleRepository } from './repository'
import { materializeRuntimeCapsuleFile, resolveRuntimeCapsulePaths } from './storage'
import { ManagedProjectManifestRepository } from './project-manifest'
import { generateCucumberConfig, generateReviewedFeature, generateSupportFiles } from './file-generator'
import { generateExecutableBindings } from './binding-generator'
import { resolveAuthoredDefinitions, type SealedRuntimeStepDefinition } from './step-definition-closure'
import {
  stepDefinitionContentHash,
  stepDefinitionIdSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import { createCustomExtensionPolicy } from '@/lib/validation-ast/extension-policy'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import {
  loadJourneyCapsuleSourceInTransaction,
  verifyJourneyResourceBytes,
  type JourneyCapsuleSource,
} from './journey-source'
import { restoreJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import {
  stepInvocationSchema,
  type StepInvocation,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import type { SelectedTestNode, SelectedTestRuntimeInput } from './selected-test-contract'

type ValidationNode = SelectedTestNode
type CapsuleFile = { path: string; role: RuntimeCapsuleManifest['files'][number]['role']; bytes: Buffer }

type RuntimeExtensionArtifact = {
  id: string
  version: string
  sourceHash: string
  compiledHash: string
  compiledSource: string
}
const runtimeExtensionArtifactSchema = z.object({
  id: z.string().min(1).max(80),
  version: z.string().regex(/^\d+(?:\.\d+){0,2}$/),
  sourceHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  compiledHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  compiledSource: z.string().max(262_144),
})
type ReviewedExtensionBinding = Extract<
  SealedRuntimeStepDefinition['definition']['execution'],
  { kind: 'reviewed-extension' }
>
type AuthoredPersistedTestRun = Prisma.TestRunGetPayload<{
  include: {
    environment: true
    targetProject: true
    testCases: {
      include: {
        testSuite: { select: { id: true; targetProjectId: true; name: true; archivedAt: true } }
        testCase: { include: { steps: true } }
      }
    }
  }
}>
type AuthoredStep = {
  id: string
  order: number
  label: string | null
  gherkinStep: string
  invocation: StepInvocation
}
type AuthoredSelection = {
  suite: { id: string; name: string }
  testCase: { id: string; title: string; description: string | null; steps: AuthoredStep[] }
}

const GENERATOR = { id: 'appraise.validation-ast-capsule', version: '2' } as const
const APPRAISE_RUNTIME_IMPORT = pathToFileURL(
  path.resolve(process.cwd(), 'packages/cucumber-runtime/dist/index.js'),
).href
const APPRAISE_HOOKS_IMPORT = pathToFileURL(path.resolve(process.cwd(), 'packages/cucumber-runtime/dist/hooks.js')).href

function withFrozenEnvironment<
  T extends {
    environment: { id: string }
    environmentSnapshotJson?: string | null
    environmentSnapshotHash?: string | null
    environmentSnapshotVersion?: number | null
  },
>(testRun: T, remoteScopeRequired = false) {
  const packet = frozenEnvironmentSnapshot(testRun, { required: remoteScopeRequired })
  if (!packet) return testRun
  return { ...testRun, environment: runtimeEnvironmentFromFrozenPacket(testRun.environment as never, packet) }
}

/** Name the test and step, because the deleted locator's own name is gone. */
function missingLocatorError(selected: AuthoredSelection[], found: Set<string>, needed: Set<string>) {
  const missing = [...needed].filter(id => !found.has(id))
  const uses = selected.flatMap(({ testCase }) =>
    [...testCase.steps]
      .sort((left, right) => left.order - right.order)
      .flatMap((step, index) =>
        Object.values(step.invocation.inputs).some(value => typeof value === 'string' && missing.includes(value))
          ? [`step ${index + 1} of “${testCase.title}”`]
          : [],
      ),
  )
  const more = uses.length > 3 ? ` and ${uses.length - 3} more` : ''
  return new ServiceError(
    `This run can’t start because a locator was deleted. It is needed by ${uses.slice(0, 3).join(', ')}${more}. Edit the test scenario and choose another locator there.`,
    'CONFLICT',
    409,
  )
}

function authoredSelection(testRun: AuthoredPersistedTestRun): AuthoredSelection[] {
  if (testRun.testCases.length === 0) throw new Error('Authored runtime capsules require at least one selected case.')
  return testRun.testCases.map(link => {
    if (
      !link.testSuite ||
      link.testSuite.targetProjectId !== testRun.targetProjectId ||
      link.testCase.targetProjectId !== testRun.targetProjectId ||
      link.testSuite.archivedAt ||
      link.testCase.archivedAt
    )
      throw new Error('Authored runtime selection must contain target-owned explicit suite/case links.')
    if (hasNativeScenarioBindings(link.testCase))
      throw new ServiceError('Review the native source to run a scenario with flow or resources.', 'CONFLICT', 409)
    if (link.testCase.steps.length === 0)
      throw new Error(`Authored test scenario ${link.testCaseId} has no executable Step Invocations.`)
    const steps = link.testCase.steps.map(step => ({
      id: step.id,
      order: step.order,
      label: step.label,
      gherkinStep: step.gherkinStep,
      invocation: stepInvocationSchema.parse(JSON.parse(step.invocationJson)),
    }))
    return {
      suite: { id: link.testSuite.id, name: link.testSuite.name },
      testCase: { id: link.testCase.id, title: link.testCase.title, description: link.testCase.description, steps },
    }
  })
}

function authoredSourceSnapshot(
  testRun: Pick<
    AuthoredPersistedTestRun,
    | 'targetProjectId'
    | 'targetProject'
    | 'environmentId'
    | 'environment'
    | 'environmentSnapshotHash'
    | 'environmentSnapshotVersion'
    | 'browserEngine'
  >,
  selected: AuthoredSelection[],
) {
  return {
    schemaVersion: '1',
    targetProjectId: testRun.targetProjectId,
    targetFingerprint: testRun.targetProject.fingerprint,
    environmentId: testRun.environmentId,
    ...(testRun.targetProject.kind === 'REMOTE_BLACK_BOX'
      ? {
          // The authored snapshot remains independent-run provenance, but its
          // executable environment identity is the already-validated
          // non-secret remote packet—not a mutable Environment lookup.
          remoteEnvironment: {
            snapshotHash: testRun.environmentSnapshotHash,
            snapshotVersion: testRun.environmentSnapshotVersion,
            binding: {
              id: testRun.environment.id,
              baseUrl: testRun.environment.baseUrl,
              expectedPageTitle: testRun.environment.expectedPageTitle ?? null,
              apiBaseUrl: testRun.environment.apiBaseUrl ?? null,
              username: testRun.environment.username ?? null,
              credentialState: testRun.environment.credentialState,
              passwordEnvironmentVariable: testRun.environment.passwordEnvironmentVariable ?? null,
            },
          },
        }
      : {}),
    browserEngine: testRun.browserEngine,
    selection: [...selected].sort((left, right) =>
      `${left.suite.id}/${left.testCase.id}`.localeCompare(`${right.suite.id}/${right.testCase.id}`),
    ),
  }
}

function matchesExtensionByteHash(value: string, expectedHash: string) {
  return (
    expectedHash === stepDefinitionContentHash(value) ||
    expectedHash === `sha256:${createHash('sha256').update(value).digest('hex')}`
  )
}

function expectedCases(node: ValidationNode, runtimeInput: SelectedTestRuntimeInput) {
  const suiteByCase = new Map<string, string>()
  for (const suite of node.appraiseArtifacts.testSuites)
    for (const caseId of suite.testCaseIds) {
      if (suiteByCase.has(caseId)) throw new Error(`Reviewed projected case ${caseId} belongs to multiple suites.`)
      suiteByCase.set(caseId, suite.id)
    }
  if (suiteByCase.size !== node.appraiseArtifacts.testCases.length)
    throw new Error('Reviewed projection has missing or extra suite/case associations.')
  if (runtimeInput.expected.scenarioCount !== runtimeInput.expected.scenarios.length)
    throw new Error('Reviewed runtime input scenario count is inconsistent.')
  const runtimeScenarioByCase = new Map(runtimeInput.expected.scenarios.map(item => [item.caseId, item]))
  if (runtimeScenarioByCase.size !== runtimeInput.expected.scenarios.length)
    throw new Error('Reviewed runtime input contains duplicate expected cases.')
  const cases = node.appraiseArtifacts.testCases.map(testCase => {
    const suiteId = suiteByCase.get(testCase.id)
    if (!suiteId) throw new Error(`Reviewed projected case ${testCase.id} has no suite.`)
    const runtimeScenario = runtimeScenarioByCase.get(testCase.id)
    if (!runtimeScenario) throw new Error(`Reviewed runtime input is missing projected case ${testCase.id}.`)
    if (
      canonicalRuntimeCapsuleJson(testCase.steps.map(step => step.id)) !==
      canonicalRuntimeCapsuleJson(runtimeScenario.stepIds)
    )
      throw new Error(`Reviewed runtime input step identities differ for case ${testCase.id}.`)
    return { validationId: node.id, suiteId, caseId: testCase.id, scenarioId: runtimeScenario.scenarioId }
  })
  const ids = cases.map(item => item.caseId)
  if (new Set(ids).size !== ids.length) throw new Error('Reviewed projection contains duplicate expected cases.')
  return cases.sort((left, right) => left.caseId.localeCompare(right.caseId))
}

const sensitiveTraceOperations = new Set([
  'browser.forms.fill',
  'browser.forms.fill.configured.credential',
  'browser.forms.fill.content.editable.element',
  'browser.forms.fill.date.input',
  'browser.forms.upload.file',
  'browser.forms.upload.stored.file',
  'browser.input.clear',
  'browser.input.fill.input.with.stored.value',
  'browser.keyboard.type.text.sequentially',
  'browser.tabs.frames.dialogs.fill.element.inside.frame',
])

function buildReviewedRuntimeCapsuleFiles(input: {
  node: ValidationNode
  runtimeInput: SelectedTestRuntimeInput
  extensionArtifacts: unknown[]
  sealedDefinitions?: Array<Pick<SealedRuntimeStepDefinition, 'step' | 'definition'>>
  verifiedRun?: JourneyCapsuleSource['verifiedRun']
  grouped?: boolean
  verifiedExtensionArtifacts?: boolean
}) {
  const cases = expectedCases(input.node, input.runtimeInput)
  // The closed definition set includes operations reached through a reviewed composition.
  const withholdTrace =
    !!input.verifiedRun ||
    (input.sealedDefinitions ?? []).some(
      ({ definition: { execution } }) =>
        execution.kind === 'operation' &&
        execution.runtime === 'browser' &&
        sensitiveTraceOperations.has(execution.handlerId),
    )
  const locatorBindings = input.runtimeInput.locatorBindings ?? []
  const bindings = input.node.appraiseArtifacts.testCases.map(testCase => ({
    caseId: testCase.id,
    steps: [...testCase.steps]
      .sort((left, right) => left.order - right.order)
      .map(step => ({
        id: step.id,
        keywordText: step.gherkinStep,
        invocation: step.invocation,
        locatorCardinalities: Object.fromEntries(
          locatorBindings
            .filter(binding => binding.caseId === testCase.id && binding.stepId === step.id)
            .map(binding => [binding.inputName, binding.cardinality]),
        ),
      })),
  }))
  if (bindings.some(testCase => testCase.steps.some(step => !step.invocation)))
    throw new Error('Runtime capsule bindings require exact Step Invocations.')
  const selectors = Object.fromEntries(
    input.runtimeInput.locators.flatMap(locator => [
      [locator.binding.id, locator.binding.value],
      ...(input.grouped ? [] : [[locator.binding.name, locator.binding.value]]),
    ]),
  )
  const extensions = input.extensionArtifacts
    .map(artifact => runtimeExtensionArtifact(artifact, input.verifiedExtensionArtifacts === true))
    .sort((left, right) => `${left.id}@${left.version}`.localeCompare(`${right.id}@${right.version}`))
    .map(extension => {
      const extensionId = stepDefinitionIdSchema.parse(extension.id)
      if (!/^\d+(?:\.\d+){0,2}$/.test(extension.version))
        throw new Error('Reviewed extension version is not a safe portable path token.')
      return {
        id: extension.id,
        version: extension.version,
        sourceHash: extension.sourceHash,
        compiledHash: extension.compiledHash,
        path: `extensions/${extensionId}/v${extension.version}.mjs`,
        role: 'extension' as const,
        bytes: Buffer.from(extension.compiledSource),
      }
    })
  const profileImports = [
    `bindings/${input.node.id}.mjs`,
    ...extensions.map(file => file.path),
    'support/world.mjs',
    'support/hooks.mjs',
  ]
  const defaultProfile = {
    paths: [`features/${input.node.id}.feature`],
    import: profileImports,
    format: ['json:reports/cucumber.json'],
    publishQuiet: true,
  }
  const files: CapsuleFile[] = [
    {
      path: `features/${input.node.id}.feature`,
      role: 'feature',
      bytes: Buffer.from(generateReviewedFeature(input.node)),
    },
    {
      path: `bindings/${input.node.id}.mjs`,
      role: 'binding',
      bytes: Buffer.from(
        generateExecutableBindings({
          bindings,
          selectors,
          operationCardinalities: Object.fromEntries(
            (input.runtimeInput.operationCardinalities ?? []).map(binding => [
              binding.operation,
              Object.fromEntries(
                (input.runtimeInput.operationCardinalities ?? [])
                  .filter(candidate => candidate.operation === binding.operation)
                  .map(candidate => [candidate.inputName, candidate.cardinality]),
              ),
            ]),
          ),
          sealedDefinitions: (input.sealedDefinitions ?? []).map(sealed => ({
            step: sealed.step,
            definition: sealed.definition,
          })),
          extensionModules: Object.fromEntries(
            extensions.map(extension => [`${extension.id}@${extension.version}`, `../${extension.path}`]),
          ),
          runtimeImport: APPRAISE_RUNTIME_IMPORT,
          guarded: !!input.verifiedRun,
          grouped: input.grouped,
        }),
      ),
    },
    ...extensions,
    ...generateSupportFiles(APPRAISE_RUNTIME_IMPORT, APPRAISE_HOOKS_IMPORT, withholdTrace, input.verifiedRun),
    {
      path: 'cucumber.mjs',
      role: 'config',
      bytes: Buffer.from(
        generateCucumberConfig({
          featurePath: defaultProfile.paths[0]!,
          imports: profileImports,
          canonicalJson: canonicalRuntimeCapsuleJson,
        }),
      ),
    },
    { path: 'expected-cases.json', role: 'expected-cases', bytes: Buffer.from(canonicalRuntimeCapsuleJson(cases)) },
  ]
  return {
    cases,
    withholdTrace,
    bindings,
    extensions: extensions.map(({ id, version, sourceHash, compiledHash, path }) => ({
      id,
      version,
      sourceHash,
      compiledHash,
      path,
    })),
    files: files.sort((left, right) => left.path.localeCompare(right.path)),
  }
}

function compiledRuntimeExtensionArtifact(
  compiled: ReturnType<typeof compiledCustomExtensionSchema.safeParse>,
): RuntimeExtensionArtifact | undefined {
  if (!compiled.success) return undefined
  const artifact = compiled.data
  stepDefinitionIdSchema.parse(artifact.extension.id)
  if (!/^\d+(?:\.\d+){0,2}$/.test(artifact.extension.version))
    throw new Error('Reviewed extension version is not a safe portable path token.')
  if (
    !matchesExtensionByteHash(artifact.source, artifact.sourceHash) ||
    !matchesExtensionByteHash(artifact.compiledSource, artifact.compiledHash)
  )
    throw new Error('Reviewed extension artifact bytes do not match their declared hashes.')
  return {
    id: artifact.extension.id,
    version: artifact.extension.version,
    sourceHash: artifact.sourceHash,
    compiledHash: artifact.compiledHash,
    compiledSource: artifact.compiledSource,
  }
}

function runtimeExtensionArtifact(value: unknown, allowVerifiedCompact = false): RuntimeExtensionArtifact {
  const compact = runtimeExtensionArtifactSchema.safeParse(value)
  if (allowVerifiedCompact && compact.success) {
    stepDefinitionIdSchema.parse(compact.data.id)
    if (!matchesExtensionByteHash(compact.data.compiledSource, compact.data.compiledHash))
      throw new Error('Runtime capsules require an exact reviewed extension compiled hash.')
    return compact.data
  }
  const artifact = compiledRuntimeExtensionArtifact(compiledCustomExtensionSchema.safeParse(value))
  if (!artifact)
    throw new Error('Runtime capsules require the exact reviewed extension artifact schema and compiled hashes.')
  return artifact
}

function requireCapsuleActions(sealedDefinitions: SealedRuntimeStepDefinition[]) {
  if (sealedDefinitions.some(row => row.definition.execution.kind === 'native-operation'))
    throw new ServiceError('Review the native source to run this Action.', 'CONFLICT', 409)
}

function reviewedExtensionBindings(sealedDefinitions: SealedRuntimeStepDefinition[]) {
  const bindings = new Map<string, ReviewedExtensionBinding>()
  for (const sealed of sealedDefinitions) {
    const execution = sealed.definition.execution
    if (execution.kind !== 'reviewed-extension') continue
    const key = `${execution.extensionId}@${execution.extensionVersion}`
    const existing = bindings.get(key)
    if (
      existing &&
      (existing.sourceHash !== execution.sourceHash ||
        existing.compiledHash !== execution.compiledHash ||
        existing.exportName !== execution.exportName)
    )
      throw new Error(`Sealed reviewed-extension binding ${key} conflicts within the definition closure.`)
    bindings.set(key, execution)
  }
  return bindings
}

async function authoredExtensionArtifacts(sealedDefinitions: SealedRuntimeStepDefinition[], prisma: PrismaClient) {
  const bindings = reviewedExtensionBindings(sealedDefinitions)
  if (bindings.size === 0) return []
  const artifacts = await prisma.stepReviewedExtension.findMany({
    where: {
      OR: [...bindings.values()].map(binding => ({ id: binding.extensionId, version: binding.extensionVersion })),
    },
  })
  const byKey = new Map(artifacts.map(artifact => [`${artifact.id}@${artifact.version}`, artifact]))
  if (byKey.size !== bindings.size)
    throw new Error('Authored runtime capsule reviewed-extension binding has no reviewed artifact.')
  return [...bindings.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, binding]) => {
      const artifact = byKey.get(key)
      if (!artifact || artifact.sourceHash !== binding.sourceHash || artifact.compiledHash !== binding.compiledHash)
        throw new Error(`Authored reviewed extension ${key} does not match its sealed Step Definition.`)
      const conformance = JSON.parse(artifact.conformanceJson)
      const conformanceHash = stepDefinitionContentHash(conformance)
      if (
        !matchesExtensionByteHash(artifact.source, artifact.sourceHash) ||
        !matchesExtensionByteHash(artifact.compiledSource, artifact.compiledHash) ||
        (artifact.conformanceHash !== conformanceHash &&
          artifact.conformanceHash !==
            `sha256:${createHash('sha256').update(canonicalContractJson(conformance)).digest('hex')}`)
      )
        throw new Error(`Authored reviewed extension ${key} lacks valid review artifact evidence.`)
      return {
        id: artifact.id,
        version: artifact.version,
        sourceHash: artifact.sourceHash,
        compiledHash: artifact.compiledHash,
        compiledSource: artifact.compiledSource,
      }
    })
}

// Resolve each scenario against its own approved inventory before combining
// definitions and selectors. Another member cannot supply a missing grant.
function journeySavedLocators(
  source: JourneyCapsuleSource,
  projectId: string,
  definitions: Awaited<ReturnType<typeof resolveAuthoredDefinitions>>['definitionByRef'],
) {
  const { identity } = source
  const saved = new Map<string, FrozenSavedLocator>()
  for (const member of identity.members ?? [identity]) {
    const rows = readPreparedSavedLocators(projectId, member.manifestJson, member.resourceHashes)
    for (const row of rows ?? []) {
      if (saved.has(row.id) && canonicalContractJson(saved.get(row.id)) !== canonicalContractJson(row))
        throw new Error('Journey scenarios disagree on a saved locator.')
      saved.set(row.id, row)
    }
    if (!identity.members) continue
    const resources = new Set(member.resourceHashes.map(item => item.id))
    const supplemental = new Set(
      source.supplementalLocators
        .filter(l => l.locatorGroupId === 'prepared:' + member.preparedCapsuleId)
        .map(l => l.id),
    )
    const selected = source.selection.find(item => item.testCase.id === member.testCaseId)!
    for (const { invocation } of selected.testCase.steps) {
      const { id, version } = invocation.step
      if (!resources.has('step:' + id + ':' + version))
        throw new Error('Journey scenario does not own its step definition.')
      const definition = definitions.get(id + '@' + version)!
      for (const input of definition.inputs) {
        if (input.type !== 'locator') continue
        const locator = invocation.inputs[input.name]
        if (typeof locator !== 'string' || (!resources.has('locator:' + locator) && !supplemental.has(locator)))
          throw new Error('Journey scenario does not own its locator.')
      }
    }
  }
  return saved
}

export class RuntimeCapsuleMaterializer {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly appraiseRoot: string,
  ) {}

  /** Authoring is executable only after it is frozen as a target-owned snapshot.
   * The snapshot is deliberately not a Quality publication and can never be
   * used as Journey evidence authority. */
  async materializeAuthored(input: { testRunId: string }) {
    return this.materializeSelected(input)
  }

  async materializeJourneyPrepared(input: { testRunId: string }) {
    const captured = await this.prisma.$transaction(async tx => {
      const source = await loadJourneyCapsuleSourceInTransaction(tx, input.testRunId)
      const context = await this.selectedSourceContext(input, source, tx)
      const invocations = context.selected.flatMap(item => item.testCase.steps.map(step => step.invocation))
      const resolved = await resolveAuthoredDefinitions({ invocations, prisma: tx })
      // Supplemental observation selectors belong only to this sealed prepared source;
      // they never become authored locator rows or frozen Discovery resources.
      for (const locator of source.supplementalLocators) resolved.locatorIds.delete(locator.id)
      for (const resource of source.resourceHashes)
        if (resource.id.startsWith('locator:')) resolved.locatorIds.add(resource.id.slice('locator:'.length))
      const approvedLocators = journeySavedLocators(source, context.testRun.targetProjectId, resolved.definitionByRef)
      const liveIds = [...resolved.locatorIds].filter(id => !approvedLocators.has(id))
      const readLocators = async () => {
        const saved = [...approvedLocators.values()].map(row => ({
          ...row,
          updatedAt: new Date(row.updatedAt),
          archivedAt: null,
        }))
        if (!liveIds.length) return saved
        const live = await tx.locator.findMany({
          where: { id: { in: liveIds } },
          select: {
            id: true,
            name: true,
            value: true,
            locatorGroupId: true,
            updatedAt: true,
            targetProjectId: true,
            archivedAt: true,
          },
          orderBy: { id: 'asc' },
        })
        return [...saved, ...live]
      }
      const locators = await readLocators()
      if (
        locators.length !== resolved.locatorIds.size ||
        new Set(locators.map(row => row.id)).size !== locators.length ||
        locators.some(
          row =>
            !resolved.locatorIds.has(row.id) ||
            row.targetProjectId !== context.testRun.targetProjectId ||
            row.archivedAt !== null,
        )
      )
        throw new Error('Journey locator capture is missing, ambiguous, archived or cross-target.')
      verifyJourneyResourceBytes(source, resolved.sealedDefinitions, locators)
      // Reconstruct integrity after capturing the actual live bytes, in this same
      // transaction. No current authored row supplies selection/compiler content.
      const reread = await loadJourneyCapsuleSourceInTransaction(tx, input.testRunId)
      const redefinitions = await resolveAuthoredDefinitions({ invocations, prisma: tx })
      const relocators = await readLocators()
      const recontext = await this.selectedSourceContext(input, reread, tx)
      if (
        canonicalContractJson(reread) !== canonicalContractJson(source) ||
        canonicalContractJson(redefinitions.sealedDefinitions) !== canonicalContractJson(resolved.sealedDefinitions) ||
        canonicalContractJson(relocators) !== canonicalContractJson(locators) ||
        canonicalContractJson(recontext) !== canonicalContractJson(context)
      )
        throw new Error('Journey source or resource bytes changed during capture.')
      // Copy only compiler fields. Archive/target checks above do not change the
      // legacy compiler hash representation with an extra archivedAt property.
      const compilerLocators = locators.map(({ id, name, value, locatorGroupId, updatedAt, targetProjectId }) => ({
        id,
        name,
        value,
        locatorGroupId,
        updatedAt,
        targetProjectId,
      }))
      return {
        context,
        source,
        ...resolved,
        locators: [...compilerLocators, ...source.supplementalLocators],
        protection: source.sharedResourceProtection,
      }
    })
    if (captured.protection === 'PROTECTED_E2')
      throw new ServiceError('E2 capsule publication requires its exact owning admission boundary.', 'CONFLICT', 409, {
        protocol: 'M06_SHARED_USE_V1',
        reason: 'UNSUPPORTED_E2_CAPSULE_PUBLICATION',
      })
    return this.materializeSelected(input, captured)
  }

  private async selectedSourceContext(
    input: { testRunId: string },
    journeySource?: JourneyCapsuleSource,
    client: Prisma.TransactionClient = this.prisma,
  ) {
    if (journeySource) {
      const persisted = await client.testRun.findUniqueOrThrow({
        where: { id: input.testRunId },
        include: {
          qualityJourneyExecutionBinding: true,
          environment: true,
          targetProject: true,
          testCases: { select: { id: true, testCaseId: true, testSuiteId: true }, orderBy: { id: 'asc' } },
        },
      })
      if (!persisted.qualityJourneyExecutionBinding || persisted.intent !== 'QUALITY_JOURNEY')
        throw new Error('Journey-owned runs require their exact persisted frozen binding.')
      const testRun = {
        ...persisted,
        targetProject: { ...persisted.targetProject, fingerprint: journeySource.identity.targetFingerprint },
        environment: restoreJourneyExecutionEnvironment(persisted),
      }
      const selected = journeySource.selection
      const sourceSnapshot = {
        ...authoredSourceSnapshot(testRun, selected),
        journey: journeySource.identity,
        environmentSnapshotHash: testRun.environmentSnapshotHash,
      }
      const validationId = `authored_${hashRuntimeCapsuleValue(sourceSnapshot).slice('sha256:'.length)}`
      return { testRun, selected, sourceSnapshot, validationId }
    }
    const persistedTestRun = await client.testRun.findUniqueOrThrow({
      where: { id: input.testRunId },
      include: {
        qualityJourneyExecutionBinding: true,
        environment: true,
        targetProject: true,
        testCases: {
          include: {
            testSuite: { select: { id: true, targetProjectId: true, name: true, archivedAt: true } },
            testCase: {
              include: {
                steps: { orderBy: { order: 'asc' } },
              },
            },
          },
          orderBy: { id: 'asc' },
        },
      },
    })
    if (persistedTestRun.qualityJourneyExecutionBinding)
      throw new Error('Journey-owned runs require their frozen prepared capsule source.')
    const testRun = withFrozenEnvironment(persistedTestRun, persistedTestRun.targetProject.kind === 'REMOTE_BLACK_BOX')
    if (testRun.intent !== 'INDEPENDENT') throw new Error()
    const selected = authoredSelection(testRun)
    const sourceSnapshot = authoredSourceSnapshot(testRun, selected)
    const validationId = `authored_${hashRuntimeCapsuleValue(sourceSnapshot).slice('sha256:'.length)}`
    if (new Set(selected.map(item => item.testCase.id)).size !== selected.length)
      throw new Error('Authored runtime selection cannot include one case through multiple suites.')
    return { testRun, selected, sourceSnapshot, validationId }
  }

  private async locatorNames(locators: Array<{ id: string; name: string; locatorGroupId: string | null }>) {
    const groupIds = [...new Set(locators.flatMap(locator => locator.locatorGroupId ?? []))]
    const groups = groupIds.length
      ? await this.prisma.locatorGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true } })
      : []
    return locatorStepNames(locators, groups)
  }

  private async materializeSelected(
    input: { testRunId: string },
    captured?: {
      source: JourneyCapsuleSource
      context: Awaited<ReturnType<RuntimeCapsuleMaterializer['selectedSourceContext']>>
      sealedDefinitions: SealedRuntimeStepDefinition[]
      definitionByRef: Awaited<ReturnType<typeof resolveAuthoredDefinitions>>['definitionByRef']
      locators: Array<{
        id: string
        name: string
        value: string
        locatorGroupId: string | null
        updatedAt: Date
        targetProjectId: string
      }>
    },
  ) {
    const { testRun, selected, sourceSnapshot, validationId } =
      captured?.context ?? (await this.selectedSourceContext(input))
    const allInvocations = selected.flatMap(item => item.testCase.steps.map(step => step.invocation))
    const { sealedDefinitions, definitionByRef, locatorIds } = captured
      ? { ...captured, locatorIds: new Set(captured.locators.map(row => row.id)) }
      : await resolveAuthoredDefinitions({
          invocations: allInvocations,
          prisma: this.prisma,
        })
    requireCapsuleActions(sealedDefinitions)
    const locators =
      captured?.locators ??
      (await this.prisma.locator.findMany({
        where: { id: { in: [...locatorIds] }, targetProjectId: testRun.targetProjectId, archivedAt: null },
        select: { id: true, name: true, value: true, locatorGroupId: true, updatedAt: true, targetProjectId: true },
      }))
    // Journey steps already have their approved wording. Saved tests keep locator IDs, which mean nothing in a report.
    const locatorNames = captured ? new Map<string, string>() : await this.locatorNames(locators)
    if (locators.length !== locatorIds.size)
      throw missingLocatorError(selected, new Set(locators.map(row => row.id)), locatorIds)
    const snapshotWithLocators = {
      ...sourceSnapshot,
      locators: locators
        .map(({ id, name, value, locatorGroupId }) => ({ id, name, value, locatorGroupId }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    }
    const sealedSourceHash = hashRuntimeCapsuleValue(snapshotWithLocators)
    const node = {
      id: validationId,
      testCaseIds: selected.map(item => item.testCase.id),
      appraiseArtifacts: {
        modules: [],
        locatorGroups: [],
        testSuites: selected.map(item => ({
          id: item.suite.id,
          name: item.suite.name,
          moduleId: `authored-module-${item.suite.id}`,
          testCaseIds: [item.testCase.id],
        })),
        testCases: selected.map(item => ({
          ...item.testCase,
          steps: item.testCase.steps.map(step => ({
            ...step,
            gherkinStep: nameLocatorsInText(step.gherkinStep, locatorNames),
            parameters: [],
          })),
        })),
        locators: locators.map(locator => ({ ...locator, locatorGroupId: locator.locatorGroupId ?? 'unassigned' })),
      },
      matrix: [{ browser: testRun.browserEngine.toLowerCase(), environment: testRun.environmentId }],
    } as ValidationNode
    const gherkin = node.appraiseArtifacts.testCases.map(testCase => ({
      caseId: testCase.id,
      steps: testCase.steps.map(step => step.gherkinStep),
    }))
    const compilerReceipt = {
      schemaVersion: '1' as const,
      catalogHash: hashRuntimeCapsuleValue(sealedDefinitions.map(item => item.step)),
      locatorGraphHash: hashRuntimeCapsuleValue(snapshotWithLocators.locators),
      environments: [testRun.environmentId],
      browsers: [testRun.browserEngine.toLowerCase()],
      runtimes: ['node'],
    }
    const runtimeInput = {
      schemaVersion: '2' as const,
      targetProjectId: testRun.targetProjectId,
      targetFingerprint: testRun.targetProject.fingerprint,
      astId: validationId,
      astHash: sealedSourceHash,
      contextHash: hashRuntimeCapsuleValue({ targetProjectId: testRun.targetProjectId, sourceHash: sealedSourceHash }),
      previewHash: hashRuntimeCapsuleValue(gherkin),
      receiptHash: sealedSourceHash,
      compilerReceipt: { ...compilerReceipt, contentHash: hashRuntimeCapsuleValue(compilerReceipt) },
      extensionPolicy: {
        ...createCustomExtensionPolicy({
          projectId: testRun.targetProjectId,
          projectFingerprint: testRun.targetProject.fingerprint,
          capabilityImports: {},
        }),
        capabilityImports: {},
      },
      rootInvocations: selected.flatMap(item =>
        item.testCase.steps.map(step => ({ caseId: item.testCase.id, stepId: step.id, invocation: step.invocation })),
      ),
      locatorBindings: selected.flatMap(item =>
        item.testCase.steps.flatMap(step => {
          const definition = definitionByRef.get(`${step.invocation.step.id}@${step.invocation.step.version}`)!
          return definition.inputs
            .filter(input => input.type === 'locator')
            .map(input => ({
              caseId: item.testCase.id,
              stepId: step.id,
              inputName: input.name,
              cardinality: 'exactlyOne' as const,
            }))
        }),
      ),
      operationCardinalities: defaultOperationDefinitions.flatMap(operation =>
        operation.inputs
          .filter(input => input.type === 'locator' && input.cardinality)
          .map(input => ({
            operation: `${operation.handler.id}@${operation.handler.version}`,
            inputName: input.name,
            cardinality: input.cardinality!,
          })),
      ),
      stepDefinitions: sealedDefinitions.map(item => item.step),
      locators: locators.map(locator => ({
        id: locator.id,
        version: '1',
        contentHash: hashRuntimeCapsuleValue(locator),
        binding: {
          id: locator.id,
          name: locator.name,
          value: locator.value,
          locatorGroupId: locator.locatorGroupId ?? 'unassigned',
        },
      })),
      extensions: [],
      matrix: node.matrix,
      expected: {
        scenarios: selected.map(item => ({
          scenarioId: `authored-scenario-${item.testCase.id}`,
          caseId: item.testCase.id,
          stepIds: item.testCase.steps.map(step => step.id),
        })),
        scenarioCount: selected.length,
      },
      gherkinHash: hashRuntimeCapsuleValue(gherkin),
    } satisfies SelectedTestRuntimeInput
    const operation = {
      id: `authored_${sealedSourceHash.slice('sha256:'.length)}`,
      sourceKind: 'AUTHORED_TEST_SNAPSHOT' as const,
      sourceHash: sealedSourceHash,
      targetProjectId: testRun.targetProjectId,
      validationHash: sealedSourceHash,
      operationHash: hashRuntimeCapsuleValue(snapshotWithLocators),
      projectionHash: hashRuntimeCapsuleValue(node),
      receiptHash: sealedSourceHash,
      runtimeInputHash: hashRuntimeCapsuleValue(runtimeInput),
    }
    const extensionArtifacts = captured ? [] : await authoredExtensionArtifacts(sealedDefinitions, this.prisma)
    const verifiedRun = captured?.source.verifiedRun
    if (
      verifiedRun &&
      (testRun.environment.credentialState !== 'NONE' ||
        testRun.environment.username ||
        testRun.environment.passwordEnvironmentVariable ||
        [verifiedRun].flat().some(policy => new URL(testRun.environment.baseUrl).origin !== policy.origin) ||
        testRun.browserEngine !== 'CHROMIUM' ||
        captured?.source.identity.nativeTarget)
    )
      throw new Error('Verified Journey execution requires its exact anonymous Chromium environment.')
    const built = buildReviewedRuntimeCapsuleFiles({
      verifiedRun,
      grouped: !!captured?.source.identity.members,
      node,
      runtimeInput,
      extensionArtifacts,
      sealedDefinitions,
      verifiedExtensionArtifacts: true,
    })
    const journeyIdentity = captured?.source.identity
    const nativeTarget = journeyIdentity?.nativeTarget
    let nativeExecution
    if (nativeTarget && captured) {
      const env = testRun.environment
      if (
        !isNativePilotEnvironment(env.baseUrl, testRun.browserEngine, !!env.username || env.credentialState !== 'NONE')
      )
        throw new Error('Native receipt requires a credential-free loopback Chromium scope.')
      const compiled = compileFrozenJourney({
        source: captured.source,
        definitions: sealedDefinitions,
        locators,
        baseUrl: env.baseUrl,
        target: nativeTarget,
      })
      nativeExecution = await sealNativeExecution(compiled, {
        identity: journeyIdentity,
        selection: captured.source.selection,
      })
      built.files.push({ path: compiled.filename, role: 'native-script', bytes: Buffer.from(compiled.source) })
    }
    // A visitor design, native run or extension must never inherit the user's stored account.
    const useLocalAccount =
      !verifiedRun &&
      !nativeExecution &&
      !built.extensions.length &&
      sealedDefinitions.some(
        ({ definition: { execution } }) =>
          execution.kind === 'operation' &&
          execution.runtime === 'browser' &&
          execution.handlerId === 'browser.forms.fill.configured.credential',
      )
    const commandReceipt = await sealCapsuleCommandReceipt({
      operation,
      testRun,
      runtimeInput,
      built,
      nativeExecution,
      useLocalAccount,
    })
    built.files.push({
      path: 'command-receipt.json',
      role: 'command-receipt',
      bytes: Buffer.from(canonicalCapsuleCommandReceipt(commandReceipt)),
    })
    built.files.sort((left, right) => left.path.localeCompare(right.path))
    const manifest = runtimeCapsuleManifestSchema.parse({
      schemaVersion: '2',
      projectId: testRun.targetProjectId,
      validationHash: sealedSourceHash,
      runId: testRun.runId,
      operationHash: operation.operationHash,
      projectionHash: operation.projectionHash,
      receiptHash: operation.receiptHash,
      runtimeInputHash: operation.runtimeInputHash,
      source: { kind: 'AUTHORED_TEST_SNAPSHOT', sourceHash: sealedSourceHash, snapshot: snapshotWithLocators },
      commandReceipt: { path: 'command-receipt.json', hash: hashCapsuleCommandReceipt(commandReceipt) },
      generator: GENERATOR,
      rootInvocations: allInvocations,
      stepDefinitions: sealedDefinitions.map(sealed => ({
        step: sealed.step,
        definition: sealed.definition,
        definitionHash: sealed.hashes.definition,
        humanProjectionHash: sealed.hashes.humanProjection,
        agentContractHash: sealed.hashes.agentContract,
        executionHash: sealed.hashes.execution,
        publicationReceiptHash: sealed.hashes.publicationReceipt,
      })),
      extensions: built.extensions,
      expectedCases: built.cases,
      files: built.files.map(file => ({
        path: file.path,
        role: file.role,
        hash: hashRuntimeCapsuleBytes(file.bytes),
        size: file.bytes.byteLength,
      })),
    })
    await new ManagedProjectManifestRepository(this.prisma, this.appraiseRoot).refresh(testRun.targetProjectId)
    const identity = { projectId: testRun.targetProjectId, validationHash: sealedSourceHash, runId: testRun.runId }
    const paths = resolveRuntimeCapsulePaths({ appraiseRoot: this.appraiseRoot, ...identity })
    return withRuntimeCapsuleLeaseHeartbeat(
      new RuntimeCapsuleLeaseRepository(this.prisma),
      identity,
      async assertOwned => {
        const blobs = new RuntimeCapsuleBlobRepository(this.prisma, this.appraiseRoot)
        for (const [index, file] of built.files.entries()) {
          await assertOwned()
          const blob = await blobs.put({
            projectId: testRun.targetProjectId,
            contentHash: manifest.files[index]!.hash,
            bytes: file.bytes,
          })
          await materializeRuntimeCapsuleFile({
            paths,
            filePath: file.path,
            blobPath: path.join(this.appraiseRoot, 'projects', testRun.targetProjectId, blob.storagePath),
            contentHash: manifest.files[index]!.hash,
            expectedSize: manifest.files[index]!.size,
          })
        }
        const row = await new RuntimeCapsuleRepository(this.prisma, this.appraiseRoot).create({
          projectId: testRun.targetProjectId,
          testRunId: testRun.id,
          runId: testRun.runId,
          validationHash: sealedSourceHash,
          manifest,
          assertLeaseOwned: assertOwned,
        })
        return { row, manifest }
      },
    )
  }
}

type LeaseIdentity = { projectId: string; validationHash: string; runId: string }

export async function withRuntimeCapsuleLeaseHeartbeat<T>(
  leases: RuntimeCapsuleLeaseRepository,
  identity: LeaseIdentity,
  work: (assertOwned: () => Promise<void>) => Promise<T>,
  options: { durationMs?: number; heartbeatMs?: number } = {},
): Promise<T> {
  const durationMs = options.durationMs ?? 30_000
  const heartbeatMs = options.heartbeatMs ?? Math.max(1_000, Math.floor(durationMs / 3))
  if (heartbeatMs >= durationMs) throw new Error('Runtime capsule heartbeat must occur before lease expiry.')
  const lease = await leases.acquire({ ...identity, durationMs })
  let heartbeatFailure: unknown
  let renewal: Promise<void> | null = null
  const renewOnce = async () => {
    if (heartbeatFailure) throw heartbeatFailure
    try {
      await leases.renew({ ...identity, ownerToken: lease.ownerToken, durationMs })
    } catch (error) {
      heartbeatFailure = error
      throw error
    }
  }
  const assertOwned = async () => {
    if (renewal) await renewal
    if (heartbeatFailure) throw heartbeatFailure
    const current = renewOnce()
    const tracked = current.finally(() => {
      if (renewal === tracked) renewal = null
    })
    renewal = tracked
    await tracked
  }
  const timer = setInterval(() => {
    if (renewal || heartbeatFailure) return
    const current = renewOnce()
    const tracked = current.finally(() => {
      if (renewal === tracked) renewal = null
    })
    renewal = tracked
    void tracked.catch(() => undefined)
  }, heartbeatMs)
  timer.unref?.()
  try {
    return await work(assertOwned)
  } finally {
    clearInterval(timer)
    const pendingRenewal = renewal as Promise<void> | null
    await pendingRenewal?.catch(() => undefined)
    const released = await leases.release({ ...identity, ownerToken: lease.ownerToken })
    if (!released) throw new Error('Runtime capsule lease ownership changed before release.')
    if (heartbeatFailure) throw heartbeatFailure
  }
}
