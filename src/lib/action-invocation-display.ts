import { reviewableText } from '@/lib/repository-collaboration/review-text'
import type { StepInvocation } from '../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import type { StepDefinitionOption } from '@/types/step-definition-option'

export type DisplayedInvocation = StepInvocation['step'] & {
  title: string
  signature: string
  parameters: Array<{ name: string; type: string; value: string }>
  saved?: boolean
  resolved: boolean
  withheld: boolean
  handler?: string
  expansion?: StepInvocation['step'][]
}

const sensitive =
  /pass(?:word|code|phrase|wd)|\bpwd\b|secret|credential|authorization|authentication|bearer|token|cookie|storage|api.?key|private.?key|one.?time.?code|\b(?:otp|pin|cvv|cvc)\b|card.?number|session.?id/i

export function exactActionDefinition<T extends StepDefinitionOption>(
  reference: StepInvocation['step'],
  definitions: readonly T[],
) {
  return definitions.find(
    ({ reference: candidate }) =>
      candidate.id === reference.id &&
      candidate.version === reference.version &&
      candidate.definitionHash === reference.definitionHash,
  )
}

function privateText(value: string) {
  return (
    !reviewableText(value, 2000) ||
    sensitive.test(value) ||
    /\/\/[^\s/]*@|(?:\/|https?:)[^\s]*[?#]|^\s*[?]|\$\{(?:env|vault)\b|^(?:env|vault):/i.test(value)
  )
}

/** Never echo a protected argument through its human sentence or label. */
export function safeActionText(text: string, action: DisplayedInvocation | null) {
  if (!text) return text
  if (!action || !action.resolved) return 'Step text unavailable'
  if (text === action.title) return text
  return action.withheld || privateText(text) ? 'Step text hidden' : text
}

function privateArgument(name: string, type: string, value: unknown) {
  if (sensitive.test(name) || /(?:variable|json)/i.test(name)) return true
  if (!['string', 'number', 'boolean', 'locator'].includes(type)) return true
  if (typeof value === 'string') return privateText(value)
  return typeof value === 'object' && value !== null
}

function displayedValue(value: unknown, hidden: boolean) {
  if (hidden) return 'Hidden value'
  return value === '' ? 'Not set' : String(value)
}

/** Only display projections of the exact invocation. Never infer a definition from presentation text. */
export function displayInvocation(
  invocation: StepInvocation,
  definitions: readonly StepDefinitionOption[] = [],
  locatorNames: ReadonlyMap<string, string> = new Map(),
  protectedLocators: ReadonlySet<string> = new Set(),
): DisplayedInvocation {
  const { step, inputs } = invocation
  const definition = exactActionDefinition(step, definitions)
  if (!definition)
    return { ...step, title: step.id, signature: step.id, parameters: [], resolved: false, withheld: true }

  const protectedAction =
    sensitive.test(step.id) ||
    sensitive.test(definition.title) ||
    definition.inputs.some(input => {
      const value = inputs[input.name]
      if (typeof value !== 'string') return false
      if (input.type === 'locator')
        return protectedLocators.has(value) || sensitive.test(locatorNames.get(value) ?? value)
      return ['key', 'name', 'attribute'].includes(input.name) && sensitive.test(value)
    })
  let withheld = false
  const parameters = Object.entries(inputs).map(([name, value]) => {
    const type = definition.inputs.find(input => input.name === name)?.type ?? 'unknown'
    const resolved = type === 'locator' && typeof value === 'string' ? (locatorNames.get(value) ?? value) : value
    const hidden = protectedAction || privateArgument(name, type, resolved)
    withheld ||= hidden && value !== ''
    return { name, type, value: displayedValue(resolved, hidden) }
  })
  return {
    ...step,
    title: definition.title,
    signature: step.id + '(' + definition.inputs.map(input => input.name + ': ' + input.type).join(', ') + ')',
    parameters,
    resolved: true,
    withheld,
  }
}

export function protectedLocatorIds(locators: ReadonlyArray<{ id: string; name: string; value?: string }>) {
  return new Set(locators.filter(row => sensitive.test(row.name) || sensitive.test(row.value ?? '')).map(row => row.id))
}
