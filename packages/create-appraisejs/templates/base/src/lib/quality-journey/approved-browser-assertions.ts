import type { z } from 'zod'
import { ServiceError } from '@/services/shared/errors'
import type { automationScenarioMaterializationSchema } from './automation-contracts'

export const approvedAssertionChanged = 'Automation changed an approved browser assertion.'
export const approvedAssertionNeedsReview = 'Scenario review needs an explicit browser assertion and expected value.'
export const approvedActionChanged = 'Automation changed an approved browser action.'

type ApprovedStep = { stepId: string; action: string; expected: string }
type Mapping = z.infer<typeof automationScenarioMaterializationSchema>['steps'][number]

const navigation = 'browser.navigation.navigate.to.environment.base.url'
const reload = 'browser.navigation.reload'
const noInputs = (mapping: Mapping) =>
  !mapping.parameters.length && !mapping.testData.length && !mapping.locatorRequirements.length

type ExactInput = { key: string; type: 'string' | 'boolean'; value: string | boolean }
type Locator = { parameter: string; reference: string; kind: 'SAVED' | 'SELECTOR' }
type Binding =
  | { kind: 'ACTION_SEQUENCE'; operations: readonly string[] }
  | { kind: 'ASSERTION' | 'ACTION'; operation: string; inputs: ExactInput[]; locator?: Locator }

const assertionRules = [
  {
    operation: 'browser.navigation.assertion.assert.url.route.equals',
    operand: 'route',
    action: /^(?:assert url route equals|verify (?:the )?(?:[a-z0-9-]+ )?route|the [a-z0-9-]+ route is open)$/i,
    approvedValue: isExactPathname,
  },
  {
    operation: 'browser.browser.assertion.assert.url.contains',
    operand: 'expected',
    action: /^assert url contains$/i,
  },
  {
    operation: 'browser.browser.assertion.assert.full.url',
    operand: 'expected',
    action: /^assert full url$/i,
    approvedValue: isExactBrowserUrl,
  },
  {
    operation: 'browser.browser.assertion.assert.page.title',
    operand: 'expected',
    action: /^assert page title$/i,
  },
]

const actionRules = [
  {
    action: /^open the [a-z0-9-]+ environment and reload the page$/i,
    expected: /^environment is open\.?$/i,
    operations: [navigation, reload],
  },
  {
    action: /^(?:navigate to (?:the )?environment base url|open (?:the )?[a-z0-9-]+ environment)$/i,
    expected: /^environment is open\.?$/i,
    operations: [navigation],
  },
  {
    action: /^reload(?: (?:the )?page)?$/i,
    expected: /^page (?:is )?reloaded\.?$/i,
    operations: [reload],
  },
]

function parseUrl(value: string, base?: string) {
  try {
    return new URL(value, base)
  } catch {
    return null
  }
}

function isExactPathname(value: string) {
  // The built-in compares URL.pathname to the lowercase operand. Refuse values that would be rewritten.
  const url = parseUrl(value, 'https://appraise.invalid')
  return value.startsWith('/') && value === value.toLowerCase() && url?.pathname === value
}

function isExactBrowserUrl(value: string) {
  const url = parseUrl(value)
  return url?.href === value && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
}

function approvedLocatorBinding(action: string, expected: string): Binding | undefined {
  const text = /^assert element equals text for locator ([a-z0-9._:-]+)$/i.exec(action)
  if (text)
    return {
      kind: 'ASSERTION',
      operation: 'browser.text.assertion.assert.element.equals.text',
      inputs: [
        { key: 'shouldEqual', type: 'boolean', value: true },
        { key: 'elementText', type: 'string', value: expected },
      ],
      locator: { kind: 'SAVED', parameter: 'elementName', reference: text[1]! },
    }
  const visible = /^assert visible (locator ([a-z0-9._:-]+)|selector (css=.+))$/i.exec(action)
  if (visible && expected === 'Element is visible')
    return {
      kind: 'ASSERTION',
      operation: 'browser.assertions.visible',
      inputs: [],
      locator: visible[2]
        ? { kind: 'SAVED', parameter: 'target', reference: visible[2] }
        : { kind: 'SELECTOR', parameter: 'target', reference: visible[3]! },
    }
  const click = /^click locator ([a-z0-9._:-]+)$/i.exec(action)
  if (click && expected === 'Click performed')
    return {
      kind: 'ACTION',
      operation: 'browser.mouse.click',
      inputs: [],
      locator: { kind: 'SAVED', parameter: 'target', reference: click[1]! },
    }
}

// Derive the type solely from the frozen action and expected result. An Automator
// operation can never classify ambiguous reviewed text as a nonassertion.
export function approvedBinding(source: ApprovedStep): Binding | undefined {
  const action = source.action.replace(/^(given|when|then|and|but)\s+/i, '')
  const assertion = assertionRules.find(rule => rule.action.test(action))
  if (assertion && assertion.approvedValue?.(source.expected) !== false) {
    return {
      kind: 'ASSERTION',
      operation: assertion.operation,
      inputs: [{ key: assertion.operand, type: 'string', value: source.expected }],
    }
  }
  const knownAction = actionRules.find(rule => rule.action.test(action) && rule.expected.test(source.expected))
  if (knownAction) return { kind: 'ACTION_SEQUENCE', operations: knownAction.operations }
  return approvedLocatorBinding(action, source.expected)
}

function matchesLocator(mapping: Mapping, locator: Locator | undefined) {
  if (!locator) return !mapping.locatorRequirements.length
  const [required, extra] = mapping.locatorRequirements
  if (!required || extra || required.parameterName !== locator.parameter) return false
  return locator.kind === 'SAVED'
    ? required.locatorId === locator.reference && !required.reviewedSelector
    : required.reviewedSelector?.selector === locator.reference && !required.locatorId
}

function matchesOperation(mapping: Mapping, binding: Extract<Binding, { operation: string }>) {
  if (mapping.operation.id !== binding.operation || mapping.operation.version !== '1') return false
  const values = [...mapping.parameters.map(input => ({ ...input, key: input.name })), ...mapping.testData]
  return (
    matchesLocator(mapping, binding.locator) &&
    values.length === binding.inputs.length &&
    binding.inputs.every(expected =>
      values.some(
        input => input.key === expected.key && input.type === expected.type && input.value === expected.value,
      ),
    )
  )
}

function matchesAction(mapped: readonly Mapping[], operations: readonly string[]) {
  return (
    mapped.length === operations.length &&
    mapped.every(
      (mapping, index) =>
        mapping.operation.id === operations[index] && mapping.operation.version === '1' && noInputs(mapping),
    )
  )
}

function stepBindingFailure(source: ApprovedStep, mapped: readonly Mapping[]) {
  const binding = approvedBinding(source)
  if (!binding) return approvedAssertionNeedsReview
  if (binding.kind === 'ACTION_SEQUENCE')
    return matchesAction(mapped, binding.operations) ? undefined : approvedActionChanged
  if (mapped.length !== 1 || !matchesOperation(mapped[0]!, binding))
    return binding.kind === 'ASSERTION' ? approvedAssertionChanged : approvedActionChanged
}

/** Require the exact typed intent of each approved source step before allowing preparation or Run. */
export function assertApprovedBrowserAssertions(steps: readonly ApprovedStep[], mappings: readonly Mapping[]) {
  let position = 0
  for (const source of steps) {
    const start = position
    while (mappings[position]?.sourceScenarioStepId === source.stepId) position++
    const failure = stepBindingFailure(source, mappings.slice(start, position))
    if (failure) throw new ServiceError(failure, 'CONFLICT')
  }
  if (position !== mappings.length) throw new ServiceError(approvedActionChanged, 'CONFLICT')
}
