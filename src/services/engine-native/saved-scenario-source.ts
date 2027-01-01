import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import type { StepDefinition, StepInvocation } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { readReviewedNativeExtension } from './reviewed-native-extension'
import type { ReviewedNativeExtension } from '@/lib/engine-native/artifact'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
import { isNativePlaywrightMutating, nativePlaywrightOperationIds } from '@/lib/engine-native/playwright'
import { isNativeSeleniumMutating, seleniumSupportedOperationIds } from '@/lib/engine-native/selenium'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import {
  engineNativePlanSchema,
  ENGINE_NATIVE_COMPILER_REVISION,
  type NativeEngine,
} from '@/lib/engine-native/artifact'
import {
  isNativeCredentialLoginActionSequence,
  nativeCredentialLoginPath,
} from '@/lib/engine-native/credential-login-scope'
import { ServiceError } from '@/services/shared/errors'
import {
  orderNativeFixtures,
  parseNativeFixtureReference,
  nativeFixtureUploadOperation,
  nativeFixtureReference,
} from '@/lib/engine-native/native-fixtures'
import { resolveNativeFixtureBindings } from './native-fixture-service'
import { isIndependentNativePreview } from '@/services/coordinator/quality-journey-shared-resource-guard-service'

function selectedEngine(framework: string | null): NativeEngine {
  if (framework === 'PLAYWRIGHT') return 'playwright'
  if (framework === 'SELENIUM') return 'selenium'
  throw new ServiceError('Choose a native automation engine for this project before preparing source.', 'CONFLICT', 409)
}

const sensitiveName =
  /pass(?:word|code|phrase)|passwd|\bpwd\b|secret|token|api[-_ ]?key|credential|\botp\b|\bpin\b|\bcvv\b|\bcvc\b|card[-_ ]?number|session[-_ ]?id/i
type NativeScalar = string | number | boolean | string[]
/** Resolve the saved, engine-neutral Action input identities into native preparation inputs.
 * Never use the legacy portable compiler's limited operation list or reinterpret a locator. */
export function normalizeStockNativeAction(input: {
  definition: StepDefinition
  invocation: StepInvocation
  engine: NativeEngine
  locators: { id: string; name: string; value: string }[]
  baseUrls: string[]
}) {
  const { definition, invocation, engine, locators, baseUrls } = input
  const execution = definition.execution
  if (execution.kind !== 'operation' || execution.handlerVersion !== '1' || invocation.store)
    throw new ServiceError(
      'This Action execution binding is not supported by the selected native engine.',
      'CONFLICT',
      409,
    )
  const operationId = execution.handlerId
  const ids = engine === 'playwright' ? nativePlaywrightOperationIds : seleniumSupportedOperationIds
  if (!ids.includes(operationId))
    throw new ServiceError(
      'This Action is not supported by the selected native engine: ' + operationId,
      'CONFLICT',
      409,
    )
  const inputs: Record<string, NativeScalar> = {}
  const locatorMetadata: string[] = []
  for (const [name, value] of Object.entries(invocation.inputs)) {
    if (sensitiveName.test(name)) throw Error('Native Action contains a protected parameter.')
    const field = definition.inputs.find(f => f.name === name)
    if (!field) throw Error('Native Action contains an unknown input.')
    if (field.type === 'locator') {
      const locator = locators.find(l => l.id === value)
      if (!locator || !reviewableText(locator.value, 2000))
        throw Error('Native Action locator is unavailable or not portable.')
      inputs[name] = locator.value
      locatorMetadata.push(locator.name, locator.value)
    } else if (
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (Array.isArray(value) && value.every(v => typeof v === 'string'))
    ) {
      inputs[name] = value as NativeScalar
    } else throw Error('Deferred, secret, and complex Action inputs are not yet eligible for native source.')
  }
  if (operationId === 'browser.navigation.goto') {
    const value = inputs.url
    if (typeof value !== 'string') throw Error('Native navigation requires a saved site path.')
    const paths = baseUrls.flatMap(baseUrl => {
      const base = URL.parse(baseUrl)
      const page = base && URL.parse(value, base)
      return page && page.origin === base.origin && !page.username && !page.password
        ? [page.pathname + page.search + page.hash]
        : []
    })
    if (!baseUrls.length || paths.length !== baseUrls.length || new Set(paths).size !== 1)
      throw Error('Native navigation must resolve to one path on the selected project site.')
    inputs.url = paths[0]
  }
  if (operationId === 'browser.browser.assertion.assert.full.url') {
    const expected = inputs.expected
    const url = typeof expected === 'string' ? URL.parse(expected) : null
    if (
      !url ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.href !== expected ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error(
        'A native full URL assertion requires a canonical HTTP(S) URL without credentials, query or fragment.',
      )
  }
  if (
    operationId === 'browser.browser.assertion.assert.url.contains' &&
    (typeof inputs.expected !== 'string' || !/^\/(?!\/)[a-z0-9/_-]+$/i.test(inputs.expected))
  )
    throw Error('Native portable URL containment Actions must check a site path.')
  if (operationId === nativeFixtureUploadOperation) parseNativeFixtureReference(inputs.filePath)
  // Generated secret variables carry only typed references, not literal secret inputs. The native preparers enforce runtime type/custody.
  const typedVariableReference = [
    'browser.random.data.generate.random.password.and.save.in.variable',
    'browser.data.diagnostics.log.stored.variable',
    'browser.input.fill.input.with.stored.value',
  ].includes(operationId)
  const typed = Object.entries(inputs).some(
    ([key, v]) =>
      !definition.inputs.some(f => f.type === 'locator' && f.name === key) &&
      !(typedVariableReference && key === 'variableName') &&
      typeof v === 'string' &&
      v !== '',
  )
  if (
    !reviewableText(JSON.stringify(inputs), 20000) ||
    (typed && sensitiveName.test(locatorMetadata.join(' '))) ||
    (typeof inputs.variableName === 'string' && sensitiveName.test(inputs.variableName) && !typedVariableReference) ||
    (typeof inputs.key === 'string' && sensitiveName.test(inputs.key))
  )
    throw Error('This Action could embed or capture protected values in portable native source.')
  return { operationId, inputs, version: '1' as const }
}

type Selection = { projectId: string; caseId: string; expectedUpdatedAt: Date }

/**
 * Reads a saved case, resolves the exact reviewed Action versions and current
 * locator/environment bindings. This reads semantic input only; it does not
 * compile or run executable code. Restrict this first slice to portable,
 * supported authored scenarios and never substitute another engine.
 */
export async function readSavedNativeScenarioPlan(tx: Prisma.TransactionClient, selection: Selection) {
  const project = await tx.targetProject.findUnique({
    where: { id: selection.projectId },
    select: { automationFramework: true },
  })
  const engine = selectedEngine(project?.automationFramework ?? null)
  const testCase = await tx.testCase.findFirst({
    where: { id: selection.caseId, targetProjectId: selection.projectId, archivedAt: null },
    select: {
      id: true,
      title: true,
      updatedAt: true,
      steps: {
        select: { id: true, order: true, invocationJson: true },
        orderBy: { order: 'asc' },
        take: 129,
      },
      flowBlocks: { select: { id: true }, take: 1 },
    },
  })
  if (!testCase || testCase.updatedAt.getTime() !== selection.expectedUpdatedAt.getTime())
    throw new ServiceError('The saved scenario changed. Reopen it before preparing native source.', 'CONFLICT', 409)
  if (testCase.flowBlocks.length)
    throw new ServiceError('Grouped flow blocks are not qualified for native preparation.', 'CONFLICT', 409)
  if (!testCase.steps.length || testCase.steps.length > 128)
    throw new ServiceError('Prepare a saved scenario with 1–128 supported Actions.', 'VALIDATION', 400)
  const invocations = testCase.steps.map(step => stepInvocationSchema.parse(JSON.parse(step.invocationJson)))
  const { sealedDefinitions, locatorIds } = await resolveAuthoredDefinitions({ invocations, prisma: tx })
  const [locators, environments] = await Promise.all([
    tx.locator.findMany({
      where: { id: { in: [...locatorIds] }, targetProjectId: selection.projectId, archivedAt: null },
      select: { id: true, name: true, value: true },
    }),
    tx.environment.findMany({
      where: { targetProjectId: selection.projectId, archivedAt: null },
      select: { baseUrl: true },
    }),
  ])
  const reviewedExtensions: ReviewedNativeExtension[] = []
  for (const sealed of sealedDefinitions) {
    if (sealed.definition.execution.kind !== 'reviewed-extension') continue
    const matching = invocations.filter(inv => canonicalContractJson(inv.step) === canonicalContractJson(sealed.step))
    if (matching.length)
      reviewedExtensions.push(
        await readReviewedNativeExtension(tx, { engine, sealed, invocations: matching, locators }),
      )
  }
  const steps = invocations.map((invocation, index) => {
    const custom = reviewedExtensions.find(
      e => canonicalContractJson(e.action) === canonicalContractJson(invocation.step),
    )
    if (custom)
      return {
        stepId: testCase.steps[index]!.id,
        operationId: invocation.step.id,
        version: '1' as const,
        inputs: invocation.inputs,
        reviewedExtension: true as const,
        action: invocation.step,
      }
    const definition = sealedDefinitions.find(
      d => canonicalContractJson(d.step) === canonicalContractJson(invocation.step),
    )?.definition
    if (!definition) throw Error('Native Action is missing its exact sealed definition.')
    const normalized = normalizeStockNativeAction({
      definition,
      invocation,
      engine,
      locators,
      baseUrls: environments.map(row => row.baseUrl),
    })
    return {
      stepId: testCase.steps[index]!.id,
      operationId: normalized.operationId,
      version: normalized.version,
      inputs: normalized.inputs,
      action: invocation.step,
    }
  })
  if (
    !['browser.navigation.goto', 'browser.navigation.navigate.to.environment.base.url'].includes(steps[0]!.operationId)
  )
    throw new ServiceError('Native preparation requires a first Action opening the selected site.', 'VALIDATION', 400)
  const isMutating = engine === 'playwright' ? isNativePlaywrightMutating : isNativeSeleniumMutating
  const changesData = reviewedExtensions.length > 0 || steps.some(s => isMutating(s.operationId))
  // Bounded qualification: source explicitly binds the single reviewed POST /login, never an export/run rewrite.
  const credentialSubmissionPath =
    engine === 'selenium' &&
    process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_QUALIFICATION === '1' &&
    process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION === '1' &&
    !reviewedExtensions.length &&
    isNativeCredentialLoginActionSequence(
      steps.map(s => s.operationId),
      'selenium',
    )
      ? nativeCredentialLoginPath
      : undefined
  const fixtures = await resolveNativeFixtureBindings(tx, selection.projectId, steps)
  const revisionDigest = createHash('sha256')
    .update(
      canonicalContractJson({
        caseId: testCase.id,
        title: testCase.title,
        steps,
        changesData,
        engine,
        ...(credentialSubmissionPath ? { credentialSubmissionPath, permissionMode: 'per-request-v1' } : {}),
        ...(fixtures.length ? { fixtures: fixtures.map(({ name, sha256 }) => ({ name, sha256 })) } : {}),
        extensions: reviewedExtensions.map(e => ({
          action: e.action,
          sourceHash: e.sourceHash,
          compiledHash: e.compiledHash,
          artifactHash: e.artifactHash,
          locatorBindings: e.locatorBindings,
        })),
      }),
    )
    .digest('hex')
  const scenarioRevisionId = testCase.id + ':' + revisionDigest
  const plan = engineNativePlanSchema.parse({
    compilerRevision: ENGINE_NATIVE_COMPILER_REVISION,
    cases: [{ caseId: testCase.id, scenarioRevisionId, title: testCase.title, steps }],
    changesData,
    ...(credentialSubmissionPath ? { credentialSubmissionPath, permissionMode: 'per-request-v1' } : {}),
    ...(reviewedExtensions.length ? { reviewedExtensions } : {}),
    ...(fixtures.length ? { fixtures } : {}),
  })
  return { engine, plan }
}

/** Explicit preparation on a previously saved scenario. Never called by Run or Export. */
export async function prepareSavedNativeScenarioInTransaction(tx: Prisma.TransactionClient, selection: Selection) {
  const { engine, plan } = await readSavedNativeScenarioPlan(tx, selection)
  return prepareReviewedEngineSource({
    repository: new EngineNativeArtifactRepository(tx),
    projectId: selection.projectId,
    engine,
    plan,
  })
}

type NativeSelection = { projectId: string; cases: Array<{ caseId: string; expectedUpdatedAt: Date }> }
/** Explicit review-time selection, up to fifty saved independent scenarios.
 * Native Run can compare the retained revision identities without invoking an emitter. */
export async function readSavedNativeSelectionPlan(tx: Prisma.TransactionClient, selection: NativeSelection) {
  if (
    !selection.cases.length ||
    selection.cases.length > 50 ||
    new Set(selection.cases.map(c => c.caseId)).size !== selection.cases.length
  )
    throw Error('Choose 1–50 distinct saved scenarios for native preparation.')
  const individual = []
  for (const c of selection.cases) {
    if (!(await isIndependentNativePreview(tx, selection.projectId, c.caseId)))
      throw Error('The native independent selection contains a Journey-owned or unverified scenario.')
    individual.push(await readSavedNativeScenarioPlan(tx, { projectId: selection.projectId, ...c }))
  }
  const engine = individual[0]!.engine
  if (individual.some(r => r.engine !== engine)) throw Error('Native selection engine changed.')
  const extensions = new Map<string, ReviewedNativeExtension>()
  for (const r of individual) {
    for (const ext of r.plan.reviewedExtensions ?? []) {
      const key = canonicalContractJson(ext.action)
      const prior = extensions.get(key)
      if (prior) {
        const { locatorBindings: priorBindings, ...priorSource } = prior
        const { locatorBindings: newBindings, ...newSource } = ext
        if (canonicalContractJson(priorSource) !== canonicalContractJson(newSource))
          throw Error('Native Action source changed within the selected scenarios.')
        for (const [id, selector] of Object.entries(newBindings))
          if (id in priorBindings && priorBindings[id] !== selector)
            throw Error('Native Action locator changed within selected scenarios.')
        extensions.set(key, { ...prior, locatorBindings: { ...priorBindings, ...newBindings } })
      } else extensions.set(key, ext)
    }
  }
  const credentialSubmissionPath = individual.find(r => r.plan.credentialSubmissionPath)?.plan.credentialSubmissionPath
  if (credentialSubmissionPath && individual.length !== 1)
    throw Error('Native login qualification requires one exact reviewed scenario.')
  const fixtures = orderNativeFixtures([
    ...new Map(
      individual.flatMap(r => (r.plan.fixtures ?? []).map(f => [nativeFixtureReference(f.name, f.sha256), f] as const)),
    ).values(),
  ])
  const plan = engineNativePlanSchema.parse({
    compilerRevision: ENGINE_NATIVE_COMPILER_REVISION,
    ...(fixtures.length ? { fixtures } : {}),
    ...(credentialSubmissionPath ? { credentialSubmissionPath, permissionMode: 'per-request-v1' } : {}),
    cases: individual.flatMap(r => r.plan.cases),
    changesData: individual.some(r => r.plan.changesData),
    ...(extensions.size ? { reviewedExtensions: [...extensions.values()] } : {}),
  })
  return { engine, plan }
}
export async function prepareSavedNativeSelectionInTransaction(
  tx: Prisma.TransactionClient,
  selection: NativeSelection,
) {
  const { engine, plan } = await readSavedNativeSelectionPlan(tx, selection)
  const prepared = await prepareReviewedEngineSource({
    repository: new EngineNativeArtifactRepository(tx),
    projectId: selection.projectId,
    engine,
    plan,
  })
  return { ...prepared, changesData: plan.changesData === true }
}
