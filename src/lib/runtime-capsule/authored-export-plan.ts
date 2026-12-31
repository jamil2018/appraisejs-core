import { nativeContracts, nativeOperation } from '@/lib/native-compiler/capabilities'
import { compilePortablePlaywrightPlan, type NativePlan } from '@/lib/native-compiler/compiler'
import { journeyContract, journeyOperation } from '@/lib/native-compiler/journey-steps'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import type { StepInvocation } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { isPortable } from './journey-export-plan'
import type { SealedRuntimeStepDefinition } from './step-definition-closure'

type AuthoredTest = {
  invocations: StepInvocation[]
  definitions: Pick<SealedRuntimeStepDefinition, 'step' | 'definition'>[]
  locators: { id: string; name: string; value: string }[]
  /** The addresses of the project's environments. An exported step keeps only the page path. */
  baseUrls: string[]
}
type PlanStep = NativePlan['steps'][number]

/** The reason is shown to the person beside the test, so it says what they can do. */
export class AuthoredExportError extends Error {}

const secretName =
  /pass(?:word|code|phrase)|passwd|\bpwd\b|secret|token|api[-_ ]?key|credential|\botp\b|\bpin\b|\bcvv\b|\bcvc\b|card[-_ ]?number|session[-_ ]?id/i

function openedPath(value: unknown, baseUrls: string[]) {
  if (typeof value !== 'string') return
  const paths = baseUrls.flatMap(baseUrl => {
    const base = URL.parse(baseUrl)
    const page = base && URL.parse(value, base)
    return page && page.origin === base.origin ? [page.pathname + page.search + page.hash] : []
  })
  return new Set(paths).size === 1 ? paths[0] : undefined
}

function operationId({ invocation, definitions }: { invocation: StepInvocation } & Pick<AuthoredTest, 'definitions'>) {
  const { id, version, definitionHash } = invocation.step
  const execution = definitions.find(
    ({ step }) => step.id === id && step.version === version && step.definitionHash === definitionHash,
  )?.definition.execution
  if (execution?.kind !== 'operation' || execution.handlerVersion !== '1')
    throw new AuthoredExportError('It uses a custom step. Only built-in steps can be exported.')
  return execution.handlerId
}

/** Replace the saved locator with its selector, and the opened address with its path. */
function resolvedInputs({ locators, baseUrls }: AuthoredTest, id: string, saved: StepInvocation['inputs'], at: string) {
  const inputs: Record<string, unknown> = { ...saved }
  if (id === journeyOperation.goto) {
    inputs.url = openedPath(inputs.url, baseUrls)
    if (!inputs.url)
      throw new AuthoredExportError(`${at} opens a page outside this project’s site. Use a page path such as /login.`)
  }
  const parameter = (journeyContract(id) ?? nativeContracts.get(id))?.locator
  if (!parameter) return { inputs }
  const locator = locators.find(row => row.id === inputs[parameter])
  if (!locator) throw new AuthoredExportError(`${at} uses a locator that is no longer saved in this project.`)
  inputs[parameter] = locator.value
  return { inputs, locator }
}

function refuseSecrets({ inputs, locator }: ReturnType<typeof resolvedInputs>, at: string) {
  const named = [locator?.name, locator?.value, inputs.name, inputs.key].join(' ')
  const typed = [inputs.value, inputs.expected].some(value => typeof value === 'string' && value !== '')
  if (!reviewableText(JSON.stringify(inputs), 20_000) || (typed && secretName.test(named)))
    throw new AuthoredExportError(
      `${at} contains what looks like a password or another secret. Exported files are shared through Git.`,
    )
}

/** The Journey emitter waits for the page to respond. Page and storage checks have only their own. */
function emittedStep(
  id: string,
  inputs: Record<string, unknown>,
): Pick<PlanStep, 'inputs' | 'locatorMode'> | undefined {
  const waiting = journeyContract(id)?.inputs.safeParse(inputs)
  if (waiting?.success) return { inputs: waiting.data as PlanStep['inputs'], locatorMode: 'journey' }
  const native = nativeContracts.get(id)
  if (!native) return
  if (!native.locator) {
    const parsed = native.inputs.safeParse(inputs)
    return parsed.success ? { inputs: parsed.data as PlanStep['inputs'] } : undefined
  }
  const selector = String(inputs[native.locator]).replace(/^css=/, '')
  const strict = native.inputs.safeParse({ ...inputs, [native.locator]: selector })
  return strict.success ? { inputs: strict.data as PlanStep['inputs'], locatorMode: 'strict' } : undefined
}

export function readPortableAuthoredStep(test: AuthoredTest, invocation: StepInvocation, index: number): PlanStep {
  const id = operationId({ invocation, definitions: test.definitions })
  const at = `Step ${index + 1}`
  if ((!journeyContract(id) && !nativeContracts.has(id)) || invocation.store)
    throw new AuthoredExportError(`${at} is a kind of step that can’t be exported yet.`)
  const resolved = resolvedInputs(test, id, invocation.inputs, at)
  refuseSecrets(resolved, at)
  const emitted = emittedStep(id, resolved.inputs)
  if (!emitted) throw new AuthoredExportError(`${at} uses an element or a value that can’t be exported yet.`)
  return { stepId: `step-${index + 1}`, operationId: id, version: '1', ...emitted }
}

/** Compile a saved test that no Journey approved, with the same steps and checks that AppraiseJS runs. */
export function readPortableAuthoredSteps(test: AuthoredTest) {
  if (!test.invocations.length) throw new AuthoredExportError('It has no steps.')
  if (test.invocations.length > 128) throw new AuthoredExportError('It has more than 128 steps.')
  const steps = test.invocations.map((invocation, index) => readPortableAuthoredStep(test, invocation, index))
  if (steps[0].operationId !== nativeOperation.navigate && steps[0].operationId !== journeyOperation.goto)
    throw new AuthoredExportError('Its first step doesn’t open a page.')
  const fixed = steps.findIndex(step => !isPortable(step))
  if (fixed >= 0)
    throw new AuthoredExportError(
      `Step ${fixed + 1} checks a full site address, so it can’t run elsewhere. Check the page path instead.`,
    )
  const changesData = steps.some(
    ({ operationId: id }) => id === journeyOperation.click || id === journeyOperation.press,
  )
  return { steps, changesData }
}

/** Legacy Cucumber-backed export. Native preparation calls only the normalized input reader above. */
export function compileAuthoredPortablePlaywright(test: AuthoredTest) {
  const { steps, changesData } = readPortableAuthoredSteps(test)
  return {
    ...compilePortablePlaywrightPlan(steps, changesData, true),
    approvedStepIds: steps.map(step => step.stepId),
    steps,
    changesData,
  }
}
