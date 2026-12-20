import type { StepDefinitionOption } from '@/types/step-definition-option'
import type { AuthoredFlowNode } from './authored-flow-model'

export function flowStepDisplay(
  item: { node: Pick<AuthoredFlowNode, 'gherkinStep' | 'invocation'> },
  stepDefinitions: StepDefinitionOption[],
  locatorNames: ReadonlyMap<string, string>,
) {
  const definition = stepDefinitions.find(
    candidate =>
      candidate.reference.id === item.node.invocation.step.id &&
      candidate.reference.version === item.node.invocation.step.version &&
      candidate.reference.definitionHash === item.node.invocation.step.definitionHash,
  )
  let gherkinStep = item.node.gherkinStep
  const parameters = Object.entries(item.node.invocation.inputs).map(([name, value]) => {
    const locator = definition?.inputs.some(input => input.name === name && input.type === 'locator')
    const display = locator && typeof value === 'string' ? locatorNames.get(value) : undefined
    const ambiguous =
      typeof value === 'string' &&
      Object.entries(item.node.invocation.inputs).some(
        ([otherName, otherValue]) => otherName !== name && typeof otherValue === 'string' && otherValue.includes(value),
      )
    if (display && gherkinStep && !ambiguous) gherkinStep = gherkinStep.replaceAll(value as string, () => display)
    return { name, value: display ?? displayParameterValue(value) }
  })
  return { gherkinStep, parameters }
}

function displayParameterValue(value: unknown): string {
  if (typeof value === 'string') return value || 'Not set'
  if (value === undefined) return 'Not set'
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}
