import { portableOperation } from './portable-operation'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { nativeContracts, nativeOperation } from '@/lib/native-compiler/capabilities'
import { compileNativePlan, compilePortablePlaywrightPlan, type NativePlan } from '@/lib/native-compiler/compiler'
import { journeyContract, journeyOperation, supportsSelenium } from '@/lib/native-compiler/journey-steps'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { operatorLocatorRequirementId } from '@/lib/quality-journey/automation-contracts'
import {
  assessNativeJourneyCompatibility,
  compileReviewedJourney,
  nativeStepInputs,
  normalizeReviewedJourney,
  preparedManifest,
  type PreparedManifest,
  type PreparedStep,
  type ReviewedCompilation,
  type ReviewedNativeSource,
} from './journey-native-plan'

type ExportStep = Pick<NativePlan['steps'][number], 'inputs' | 'locatorMode'>
type Unsupported = { eligible: false; reason: string; stepId?: string; operationId?: string }
export type JourneyExportCompatibility = { eligible: true; operations: number; selenium: boolean } | Unsupported

function reviewedSelector(manifest: PreparedManifest, step: PreparedStep, parameterName: string) {
  const [binding, extra] = step.locatorRequirements
  if (!binding || extra || binding.parameterName !== parameterName) return
  if (binding.locatorId)
    return binding.reviewedSelector
      ? undefined
      : manifest.savedLocators?.find(row => row.id === binding.locatorId)?.value
  const reviewed = binding.reviewedSelector
  return reviewed && binding.requirementId === operatorLocatorRequirementId(manifest.sourceScenarioRevisionId, reviewed)
    ? reviewed.selector
    : undefined
}

function sitePath(value: unknown) {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  return { origin: url.origin, path: url.pathname + url.search + url.hash }
}

/** Read one approved operation as Journey input, keeping only the path of the page it opens. */
function journeyStep(manifest: PreparedManifest, step: PreparedStep): ExportStep | undefined {
  const contract = journeyContract(step.operation.id)
  if (!contract) return
  const entries = [
    ...step.parameters.map(input => [input.name, input.value] as const),
    ...step.testData.map(input => [input.key, input.value] as const),
  ]
  const inputs = Object.fromEntries(entries)
  if (Object.keys(inputs).length !== entries.length) return
  if (step.operation.id === journeyOperation.goto) inputs.url = sitePath(inputs.url)?.path
  if (contract.locator) {
    if (Object.hasOwn(inputs, contract.locator)) return
    inputs[contract.locator] = reviewedSelector(manifest, step, contract.locator)
  } else if (step.locatorRequirements.length) return
  const parsed = contract.inputs.safeParse(inputs)
  return parsed.success ? { inputs: parsed.data as ExportStep['inputs'], locatorMode: 'journey' } : undefined
}

// These checks were exported before the Journey emitter could read them, so approved tests keep that source.
const keepsNativeSource = new Set<string>([journeyOperation.text, journeyOperation.contains])

/** Prefer the Journey emitter, which waits for the page to respond. Page and storage checks keep their own. */
function exportStep(manifest: PreparedManifest, step: PreparedStep): ExportStep | undefined {
  const journey = journeyStep(manifest, step)
  if (journey && !keepsNativeSource.has(step.operation.id)) return journey
  const contract = nativeContracts.get(step.operation.id)
  const inputs = contract && nativeStepInputs(manifest, step)
  if (!inputs || !contract.inputs.safeParse(inputs).success) return journey
  return { inputs: inputs as ExportStep['inputs'], ...(contract.locator && { locatorMode: 'strict' as const }) }
}

function hasCurrentHandler({ operation }: PreparedStep) {
  const registered = defaultOperationDefinitions.find(
    row => row.id === operation.id && row.version === operation.version,
  )
  return (
    operation.version === '1' &&
    !!registered &&
    canonicalContractJson(registered.handler) === canonicalContractJson(operation.handler)
  )
}

function unsupportedReason(manifest: PreparedManifest, step: PreparedStep, index: number, portable: boolean) {
  const { id } = step.operation
  if (!nativeContracts.has(id) && !journeyContract(id)) return 'Export does not support this kind of step yet.'
  if (portable ? !portableOperation(step.operation) : !hasCurrentHandler(step))
    return 'This step was prepared with another version of AppraiseJS. Prepare it again.'
  if (index === 0 && id !== nativeOperation.navigate && id !== journeyOperation.goto)
    return 'An exported test must start by opening a page.'
  if (!exportStep(manifest, step)) return 'Export cannot reproduce the approved values or element for this step.'
}

function openedSites({ steps }: PreparedManifest) {
  return new Set(
    steps
      .filter(step => step.operation.id === journeyOperation.goto)
      .map(step => sitePath(step.parameters.find(input => input.name === 'url')?.value)?.origin),
  )
}

/** Decide whether an approved, prepared check can become standalone code. This does not affect which runner AppraiseJS uses. */
export function assessJourneyExport(manifestJson: string, portable = false): JourneyExportCompatibility {
  const native = assessNativeJourneyCompatibility(manifestJson)
  if (native.eligible) return { eligible: true, operations: native.operations, selenium: true }
  const parsed = preparedManifest.safeParse(readJson(manifestJson))
  if (!parsed.success) return native
  const manifest = parsed.data
  const { steps } = manifest
  const bindings = steps.flatMap(step => step.locatorRequirements)
  if (canonicalContractJson(manifest.locatorRequirements ?? []) !== canonicalContractJson(bindings))
    return { eligible: false, reason: 'The locator bindings differ from the approved steps.' }
  if (!steps.length || steps.length > 128)
    return { eligible: false, reason: 'Export supports tests with one to 128 operations.' }
  if (openedSites(manifest).size > 1) return { eligible: false, reason: 'Export supports tests that stay on one site.' }
  for (const [index, step] of steps.entries()) {
    const reason = unsupportedReason(manifest, step, index, portable)
    if (reason) return { eligible: false, reason, stepId: step.stepId, operationId: step.operation.id }
  }
  const selenium = steps.every(step =>
    supportsSelenium({ operationId: step.operation.id, ...exportStep(manifest, step)! }),
  )
  return { eligible: true, operations: steps.length, selenium }
}

function readJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

const exportPlan = { assess: assessJourneyExport, read: exportStep }

/** Compile one approved check for one saved environment. Checks the native runners already accept keep their exact source. */
export function exportReviewedJourney(input: ReviewedCompilation & { changesData?: boolean }) {
  if (assessNativeJourneyCompatibility(input.identity.manifestJson).eligible) return compileReviewedJourney(input)
  const { steps, approvedStepIds } = normalizeReviewedJourney(input, exportPlan)
  if (input.target === 'selenium' && !steps.every(supportsSelenium))
    throw new Error('This check uses an element that Selenium cannot select. Export it for Playwright.')
  return {
    ...compileNativePlan({ version: 1, baseUrl: input.baseUrl, steps }, input.target, input.changesData),
    operationIds: steps.map(step => step.operationId),
    approvedStepIds,
  }
}

const portablePlan = {
  ...exportPlan,
  assess: (json: string) => assessJourneyExport(json, true),
  operation: portableOperation,
}
const portableAssertions = new Set<string>([nativeOperation.title, nativeOperation.urlContains])

/** Opening the configured page, its title and optionally its route. These exports keep their original source. */
function isPageCheck(steps: Array<{ operation: { id: string } }>) {
  const ids = steps.map(step => step.operation.id)
  return (
    ids[0] === nativeOperation.navigate &&
    ids.includes(nativeOperation.title) &&
    ids.slice(1).every(id => portableAssertions.has(id)) &&
    new Set(ids).size === ids.length
  )
}

/** Compile one approved check without any site address, so it can run against any deployment of the same app. */
export function compileReviewedPortablePlaywright(
  input: ReviewedNativeSource & { changesData?: boolean },
  reference?: string,
) {
  const manifest = preparedManifest.parse(readJson(input.identity.manifestJson))
  const { steps, approvedStepIds } = isPageCheck(manifest.steps)
    ? normalizeReviewedJourney(input)
    : normalizeReviewedJourney(input, portablePlan)
  if (!steps.every(isPortable)) throw new Error('This check names one site address. Check the page path instead.')
  return { ...compilePortablePlaywrightPlan(steps, input.changesData, false, reference), approvedStepIds, steps }
}

export function isPortable({ operationId, inputs }: NativePlan['steps'][number]) {
  if (operationId === nativeOperation.fullUrl) return false
  return (
    operationId !== nativeOperation.urlContains ||
    (typeof inputs.expected === 'string' && /^\/(?!\/)[a-z0-9/_-]+$/i.test(inputs.expected))
  )
}
