import {
  assertSavedLocatorInventory,
  readPreparedSavedLocators,
  savedLocatorInventorySchema,
} from '@/lib/quality-journey/saved-locator-snapshot'
import { z } from 'zod'
import { nativeContracts, nativeCssSelector } from '@/lib/native-compiler/capabilities'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { computeStepReferenceHash } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { compileNativePlan, nativeOperation, type NativePlan, type NativeTarget } from '@/lib/native-compiler/compiler'
import {
  automationScenarioMaterializationSchema,
  operatorLocatorRequirementId,
} from '@/lib/quality-journey/automation-contracts'
import type { JourneyCapsuleSource, FrozenSource } from './journey-source'
import type { SealedRuntimeStepDefinition } from './step-definition-closure'

const mapped = automationScenarioMaterializationSchema.shape.steps.element
export const preparedManifest = z.object({
  kind: z.literal('PREPARED_RUNTIME_CAPSULE'),
  sourceScenarioRevisionId: z.string(),
  sourceScenarioContentHash: z.string(),
  locatorRequirements: mapped.shape.locatorRequirements.optional(),
  savedLocators: savedLocatorInventorySchema.optional(),
  steps: z.array(
    z.object({
      stepId: z.string(),
      definition: mapped.shape.stepDefinition,
      operation: mapped.shape.operation,
      parameters: mapped.shape.parameters,
      testData: mapped.shape.testData,
      locatorRequirements: mapped.shape.locatorRequirements,
    }),
  ),
})

export type PreparedManifest = z.infer<typeof preparedManifest>
export type PreparedStep = PreparedManifest['steps'][number]

function approvedSelector(manifest: PreparedManifest, binding: PreparedStep['locatorRequirements'][number]) {
  const { locatorId, reviewedSelector } = binding
  if (locatorId && !reviewedSelector) return manifest.savedLocators?.find(row => row.id === locatorId)?.value
  if (!binding.runtimeParameter || locatorId || !reviewedSelector || reviewedSelector.evidenceHash) return
  return binding.requirementId === operatorLocatorRequirementId(manifest.sourceScenarioRevisionId, reviewedSelector)
    ? reviewedSelector.selector
    : undefined
}

export function nativeStepInputs(manifest: PreparedManifest, step: PreparedStep) {
  const contract = nativeContracts.get(step.operation.id)
  if (!contract || step.testData.length) return
  const inputs = Object.fromEntries(step.parameters.map(p => [p.name, p.value]))
  if (Object.keys(inputs).length !== step.parameters.length || step.parameters.some(p => p.type !== typeof p.value))
    return
  const requirements = step.locatorRequirements
  if (!contract.locator) return requirements.length ? undefined : inputs
  const [binding] = requirements
  if (
    requirements.length !== 1 ||
    !binding ||
    binding.parameterName !== contract.locator ||
    Object.hasOwn(inputs, binding.parameterName) ||
    !manifest.locatorRequirements?.some(
      requirement => canonicalContractJson(requirement) === canonicalContractJson(binding),
    )
  )
    return
  const value = approvedSelector(manifest, binding)
  if (value === undefined) return
  const selector = nativeCssSelector.safeParse(value.startsWith('css=') ? value.slice('css='.length) : value)
  if (!selector.success) return
  return { ...inputs, [binding.parameterName]: selector.data }
}

export function isNativePilotEnvironment(baseUrl: string, browser: string, hasCredentials: boolean) {
  const url = new URL(baseUrl)
  return (
    browser === 'CHROMIUM' &&
    !hasCredentials &&
    url.protocol === 'http:' &&
    ['127.0.0.1', '[::1]'].includes(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  )
}

type NativeCompatibility =
  | { eligible: true; operations: number; supplementalLocators?: true }
  | { eligible: false; reason: string; stepId?: string; operationId?: string }

/** Assess immutable prepared-manifest semantics without reading the project, touching a browser, or requesting permission. */
export function assessNativeJourneyCompatibility(manifestJson: string): NativeCompatibility {
  let value: unknown
  try {
    value = JSON.parse(manifestJson)
  } catch {
    return { eligible: false, reason: 'The prepared manifest is unreadable.' }
  }
  const parsed = preparedManifest.safeParse(value)
  if (!parsed.success) {
    const index = parsed.error.issues.find(issue => issue.path[0] === 'steps' && typeof issue.path[1] === 'number')
      ?.path[1]
    const identity = z.object({ steps: z.array(z.unknown()) }).safeParse(value)
    const row =
      typeof index === 'number' && identity.success
        ? z
            .object({
              stepId: z.string().max(200).optional(),
              operation: z.object({ id: z.string().max(200) }).optional(),
            })
            .safeParse(identity.data.steps[index])
        : undefined
    return {
      eligible: false,
      reason: 'The prepared check lacks a complete reviewed operation, definition or binding.',
      ...(row?.success ? { stepId: row.data.stepId, operationId: row.data.operation?.id } : {}),
    }
  }
  const { steps, locatorRequirements } = parsed.data
  const requirements = steps.flatMap(step => step.locatorRequirements)
  const supplemental = requirements.filter(requirement => requirement.reviewedSelector)
  const firstLocatorStep = steps.find(step => step.locatorRequirements.length)
  if (requirements.length && canonicalContractJson(locatorRequirements ?? []) !== canonicalContractJson(requirements))
    return {
      eligible: false,
      reason: 'The locator bindings differ from the approved steps.',
      stepId: firstLocatorStep?.stepId,
      operationId: firstLocatorStep?.operation.id,
    }
  const supplementalIds = new Set(supplemental.map(requirement => requirement.requirementId))
  if (
    supplemental.some(requirement => supplementalIds.has(requirement.reviewedSelector!.reason)) ||
    (supplemental.length > 0 && parsed.data.savedLocators)
  )
    return { eligible: false, reason: 'Mixed or ambiguous locator inventories still require the legacy runner.' }
  if (parsed.data.savedLocators) {
    try {
      assertSavedLocatorInventory(
        parsed.data.savedLocators[0]!.targetProjectId,
        parsed.data.savedLocators,
        requirements.flatMap(requirement => (requirement.locatorId ? [requirement.locatorId] : [])),
      )
    } catch {
      return { eligible: false, reason: 'Saved locator bindings are missing or ambiguous.' }
    }
  }
  if (!steps.length || steps.length > 128)
    return { eligible: false, reason: 'The native pilot supports one to 128 reviewed operations.' }
  for (const [index, step] of steps.entries()) {
    const id = step.operation.id
    const unsupported = (reason: string): NativeCompatibility => ({
      eligible: false,
      stepId: step.stepId,
      operationId: id,
      reason,
    })
    const contract = nativeContracts.get(id)
    if (!contract?.managed) return unsupported('This operation has not qualified for managed native execution.')
    const registered = defaultOperationDefinitions.find(
      item => item.id === id && item.version === step.operation.version,
    )
    if (
      !registered ||
      step.operation.version !== '1' ||
      canonicalContractJson(registered.handler) !== canonicalContractJson(step.operation.handler)
    )
      return unsupported('This handler or version has not qualified for managed native execution.')
    if (index === 0 && id !== nativeOperation.navigate)
      return unsupported('The first native operation must open the frozen environment URL.')
    if (
      contract.locator &&
      !registered.inputs.some(
        input =>
          input.name === contract.locator &&
          input.type === 'locator' &&
          input.cardinality === (contract.locatorCardinality ?? 'exactlyOne'),
      )
    )
      return unsupported('The operation does not declare the qualified locator cardinality.')
    if (step.testData.length || (!contract.locator && step.locatorRequirements.length))
      return unsupported('These reviewed locator or data bindings still require the legacy runner.')
    const inputs = nativeStepInputs(parsed.data, step)
    if (!inputs || !contract.inputs.safeParse(inputs).success)
      return unsupported('The frozen parameters do not match this operation’s qualified input contract or expectation.')
  }
  return {
    eligible: true,
    operations: steps.length,
    ...(supplemental.length ? { supplementalLocators: true as const } : {}),
  }
}

export function nativePilotTarget(input: {
  projectId: string
  baseUrl: string
  browser: string
  hasCredentials: boolean
  manifestJson: string
  resourceHashes?: unknown
}): NativeTarget | undefined {
  if (
    process.env.APPRAISE_NATIVE_JOURNEY_PROJECT !== input.projectId ||
    !isNativePilotEnvironment(input.baseUrl, input.browser, input.hasCredentials)
  )
    return
  const target = process.env.APPRAISE_NATIVE_JOURNEY_TARGET || 'playwright'
  if (target !== 'playwright' && target !== 'selenium') return
  const compatibility = assessNativeJourneyCompatibility(input.manifestJson)
  if (!compatibility.eligible) return
  try {
    readPreparedSavedLocators(
      input.projectId,
      input.manifestJson,
      Array.isArray(input.resourceHashes) ? input.resourceHashes : undefined,
    )
  } catch {
    return
  }
  // An ordinary locator row can alias a supplemental invocation in the retained runtime map.
  if (
    compatibility.supplementalLocators &&
    Array.isArray(input.resourceHashes) &&
    input.resourceHashes.some(resource => typeof resource?.id === 'string' && resource.id.startsWith('locator:'))
  )
    return
  return target
}

export type ReviewedNativeSource = {
  identity: Pick<FrozenSource, 'manifestJson' | 'testCaseId' | 'scenarioRevisionId' | 'scenarioContentHash'>
  selection: JourneyCapsuleSource['selection']
  definitions: Array<Pick<SealedRuntimeStepDefinition, 'step' | 'definition'>>
  locators: Array<{ id: string; value: string; name?: string }>
}

export type ReviewedCompilation = ReviewedNativeSource & { baseUrl: string; target: NativeTarget }

export function compileFrozenJourney(
  input: Omit<ReviewedCompilation, 'identity' | 'selection'> & { source: JourneyCapsuleSource },
) {
  if (input.source.identity.members) throw new Error('Native execution requires a single Journey scenario.')
  return compileReviewedJourney({ ...input, identity: input.source.identity, selection: input.source.selection })
}

/** Both callers verify scope, approval, prepared manifest hash, target binding and definition/locator resource bytes first. */
export function compileReviewedJourney(input: ReviewedCompilation) {
  const reviewed = normalizeReviewedJourney(input)
  return {
    ...compileNativePlan({ version: 1, baseUrl: input.baseUrl, steps: reviewed.steps }, input.target),
    operationIds: reviewed.steps.map(step => step.operationId),
    approvedStepIds: reviewed.approvedStepIds,
  }
}

type PlanReader = {
  operation?: (operation: PreparedStep['operation']) => (typeof defaultOperationDefinitions)[number] | undefined
  assess: (manifestJson: string) => { eligible: true } | { eligible: false; reason: string }
  read: (
    manifest: PreparedManifest,
    step: PreparedStep,
  ) => Pick<NativePlan['steps'][number], 'inputs' | 'locatorMode'> | undefined
}

const managedPlan: PlanReader = {
  assess: assessNativeJourneyCompatibility,
  read(manifest, step) {
    const inputs = nativeStepInputs(manifest, step)
    return (
      inputs && {
        ...(step.locatorRequirements.length ? { locatorMode: 'strict' as const } : {}),
        inputs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).parse(inputs),
      }
    )
  },
}

export function normalizeReviewedJourney(input: ReviewedNativeSource, reader = managedPlan) {
  const { identity, selection } = input
  const manifest = preparedManifest.parse(JSON.parse(identity.manifestJson))
  const selected = selection[0]?.testCase
  if (
    !selected ||
    selection.length !== 1 ||
    selected.id !== identity.testCaseId ||
    manifest.sourceScenarioRevisionId !== identity.scenarioRevisionId ||
    manifest.sourceScenarioContentHash !== identity.scenarioContentHash ||
    manifest.steps.length !== selected.steps.length
  )
    throw new Error('Native plan differs from its approved Journey source.')
  const compatibility = reader.assess(identity.manifestJson)
  if (!compatibility.eligible)
    throw new Error('Native operation differs from its frozen definition or binding: ' + compatibility.reason)
  const definitions = new Map(input.definitions.map(item => [canonicalContractJson(item.step), item.definition]))
  const steps: NativePlan['steps'] = manifest.steps.map((row, index) => {
    const selectedStep = selected.steps[index]!
    const ref = canonicalContractJson(row.definition)
    const definition = definitions.get(ref)
    const execution = definition?.execution
    const catalog = reader.operation
      ? reader.operation(row.operation)
      : defaultOperationDefinitions.find(item => item.id === row.operation.id && item.version === row.operation.version)
    if (
      !definition ||
      computeStepReferenceHash(definition) !== row.definition.definitionHash ||
      !catalog ||
      canonicalContractJson(row.operation.handler) !== canonicalContractJson(catalog.handler) ||
      canonicalContractJson(selectedStep.invocation.step) !== ref ||
      execution?.kind !== 'operation' ||
      execution.handlerId !== row.operation.handler.id ||
      execution.handlerVersion !== '1' ||
      row.operation.handler.version !== '1' ||
      row.operation.version !== '1' ||
      row.operation.id !== execution.handlerId
    )
      throw new Error('Native operation differs from its frozen definition and invocation.')
    const rawInputs: Record<string, unknown> = Object.fromEntries([
      ...row.parameters.map(p => [p.name, p.value]),
      ...row.testData.map(p => [p.key, p.value]),
      ...row.locatorRequirements.map(p => [p.parameterName, p.locatorId ?? p.requirementId]),
    ])
    if (
      Object.keys(rawInputs).length !== row.parameters.length + row.testData.length + row.locatorRequirements.length ||
      canonicalContractJson(rawInputs) !== canonicalContractJson(selectedStep.invocation.inputs)
    )
      throw new Error('Native inputs differ from the approved invocation.')
    if ('store' in selectedStep.invocation) throw new Error('Stored outputs require the legacy runner.')
    const normalized = reader.read(manifest, row)
    if (!normalized) throw new Error('Native plan lacks its qualified frozen inputs.')
    const locator = row.locatorRequirements[0]
    if (locator) {
      const id = locator.locatorId ?? locator.requirementId
      const value = locator.locatorId
        ? manifest.savedLocators?.find(row => row.id === id)?.value
        : locator.reviewedSelector?.selector
      const matches = input.locators.filter(item => item.id === id)
      if (
        matches.length !== 1 ||
        matches[0]?.value !== value ||
        input.locators.some(item => item.id !== id && item.name === id)
      )
        throw new Error('The frozen locator is missing, duplicated or changed.')
    }
    return {
      stepId: selectedStep.id,
      operationId: execution.handlerId,
      version: '1',
      ...normalized,
    }
  })
  return { steps, approvedStepIds: manifest.steps.map(step => step.stepId) }
}
