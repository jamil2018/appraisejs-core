import { canonicalRuntimeCapsuleJson } from './contracts'
import type { SealedStepDefinition } from '../../../packages/cucumber-runtime/src/step-definitions/dispatcher'

type GeneratedBindingStep = {
  keywordText: string
  invocation: { presentation?: unknown; [key: string]: unknown }
  locatorCardinalities?: Record<string, 'exactlyOne' | 'collection'>
}

function registrationLines(bindings: unknown, grouped = false): string {
  if (!Array.isArray(bindings)) return ''
  const expressions = new Set<string>()
  return bindings
    .flatMap(testCase =>
      testCase && typeof testCase === 'object' && Array.isArray((testCase as { steps?: unknown }).steps)
        ? (testCase as { steps: GeneratedBindingStep[] }).steps
        : [],
    )
    .flatMap(step => {
      const separator = step.keywordText.indexOf(' ')
      const keyword = step.keywordText.slice(0, separator)
      const expressionText = step.keywordText.slice(separator + 1)
      if (expressions.has(expressionText)) return []
      expressions.add(expressionText)
      const expression = expressionText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return [
        `registrations[${JSON.stringify(keyword)}](new RegExp(${JSON.stringify(`^${expression}$`)}), async function () { await dispatch(this, ${grouped ? 'currentStep(this)' : canonicalRuntimeCapsuleJson(step)}) })`,
      ]
    })
    .join('\n')
}

function managedEditFailureHandler(sealedDefinitions: readonly SealedStepDefinition[]): string {
  const protectedSteps = sealedDefinitions
    .filter(
      ({ definition: { execution } }) =>
        execution.kind === 'operation' &&
        execution.runtime === 'browser' &&
        execution.handlerVersion === '1' &&
        ['browser.forms.fill', 'browser.input.clear'].includes(execution.handlerId),
    )
    .map(({ step: { id, version, definitionHash } }) => JSON.stringify([id, version, definitionHash]))
  if (protectedSteps.length === 0) return ''

  // Keep driver errors out of Cucumber's formatters, which retain both the message and stack.
  return `const protectedEditSteps = new Set(${canonicalRuntimeCapsuleJson(protectedSteps)})
const dispatchWithValueFreeEditFailure = async input => {
  try {
    return await dispatchStepInvocation(input)
  } catch (error) {
    const { id, version, definitionHash } = input.invocation.step
    if (error?.name !== 'OperationExecutionError' || error.code !== 'operation_execution_failed' ||
        !protectedEditSteps.has(JSON.stringify([id, version, definitionHash]))) throw error
    throw Object.assign(new Error('The approved text edit could not be completed. Check that the target is present, visible, enabled and editable.'), {
      name: 'OperationExecutionError', code: 'operation_execution_failed',
    })
  }
}
`
}

export function generateExecutableBindings(input: {
  bindings: unknown
  selectors: Record<string, string>
  operationCardinalities?: Record<string, Record<string, 'exactlyOne' | 'collection'>>
  sealedDefinitions: readonly SealedStepDefinition[]
  extensionModules: Record<string, string>
  runtimeImport: string
  guarded?: boolean
  grouped?: boolean
}) {
  const staticRegistrations = registrationLines(input.bindings, input.grouped)
  const editFailureHandler = input.guarded
    ? `const dispatchWithValueFreeEditFailure = async input => {
  try { return await dispatchStepInvocation(input) }
  catch { throw new Error(await input.context.world.missedText?.() ?? 'The approved browser operation failed. Check the current page against the verified design.') }
}
`
    : managedEditFailureHandler(input.sealedDefinitions)
  return `import { Given, When, Then, dispatchStepInvocation } from '${input.runtimeImport}'

const cases = ${canonicalRuntimeCapsuleJson(input.bindings)}
const selectors = ${canonicalRuntimeCapsuleJson(input.selectors)}
const operationCardinalities = ${canonicalRuntimeCapsuleJson(input.operationCardinalities ?? {})}
const sealedDefinitions = ${canonicalRuntimeCapsuleJson(input.sealedDefinitions)}
const extensionModules = Object.fromEntries(Object.entries(${canonicalRuntimeCapsuleJson(input.extensionModules)}).map(([key, value]) => [key, new URL(value, import.meta.url).href]))
const registrations = { Given, When, Then, And: Given }
const locatorName = reference => typeof reference === 'string' ? reference : reference?.id
const locatorNames = reference => {
  const name = locatorName(reference)
  if (typeof name !== 'string') return []
  return name.startsWith('locator_') ? [name, name.slice('locator_'.length)] : [name, 'locator_' + name]
}
const reviewedSelector = reference => locatorNames(reference).map(name => selectors[name]).find(Boolean) ?? null
const resolveLocator = (world, reference) => {
  const selector = reviewedSelector(reference)
  if (!selector) throw new Error('Reviewed locator could not be resolved.')
  return world.page.locator(selector)
}
const resolveSelector = reference => reviewedSelector(reference)
${editFailureHandler}const dispatch = async (world, step) => {
  const baseUrl = process.env.APPRAISE_BASE_URL ?? 'http://localhost'
  await ${editFailureHandler ? 'dispatchWithValueFreeEditFailure' : 'dispatchStepInvocation'}({
    invocation: step.invocation,
    sealedDefinitions,
    context: {
      world,
      resolveLocator: reference => resolveLocator(world, reference),
      resolveSelector,
      locatorCardinalities: step.locatorCardinalities,
      operationCardinalities,
      extensionModules,
      baseUrl,
      environment: {
        baseUrl,
        ...(process.env.APPRAISE_ENV_USERNAME ? { username: process.env.APPRAISE_ENV_USERNAME } : {}),
        ...(process.env.APPRAISE_ENV_PASSWORD ? { password: process.env.APPRAISE_ENV_PASSWORD } : {}),
      },
    },
  })
}
${input.grouped ? groupedSteps(input.runtimeImport) : uniqueSteps}${staticRegistrations}
`
}

// Gherkin phrases can be identical across approved scenarios with different
// inputs. Select from the frozen invocations by world, case and step index.
function groupedSteps(runtimeImport: string) {
  return `import { createRequire } from 'node:module'
const { BeforeStep } = createRequire(${JSON.stringify(runtimeImport)})('@cucumber/cucumber')
const active = new WeakMap()
const byCase = new Map(cases.map(c => ['@tc_' + c.caseId, c]))
if (byCase.size !== cases.length) throw new Error('Duplicate Journey case.')
BeforeStep(function ({pickle, pickleStep}) {
  const tags = pickle.tags.filter(t => t.name.startsWith('@tc_'))
  const test = tags.length === 1 && byCase.get(tags[0].name)
  const index = pickle.steps.findIndex(s => s.id === pickleStep.id)
  const step = test && test.steps[index]
  if (!step || test.steps.length !== pickle.steps.length ||
      step.keywordText.slice(step.keywordText.indexOf(' ') + 1) !== pickleStep.text)
    throw new Error('The Journey case or step differs from its approved binding.')
  active.set(this, step)
})
function currentStep(world) {
  const step = active.get(world)
  if (!step) throw new Error('Missing Journey step binding.')
  active.delete(world)
  return step
}
`
}

const uniqueSteps = `const registeredExpressions = new Map()
for (const testCase of cases) for (const step of testCase.steps) {
  const expressionText = step.keywordText.slice(step.keywordText.indexOf(' ') + 1)
  const { presentation: _presentation, ...executionInvocation } = step.invocation
  const signature = JSON.stringify({ invocation: executionInvocation })
  const existingSignature = registeredExpressions.get(expressionText)
  if (existingSignature !== undefined) {
    if (existingSignature !== signature) throw new Error(\`Reviewed steps reuse "\${expressionText}" with different invocations.\`)
    continue
  }
  registeredExpressions.set(expressionText, signature)
}
`
