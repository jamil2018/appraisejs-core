import type { StepInvocation } from '../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import type { StepDefinitionOption } from '@/types/step-definition-option'

export type DisplayedInvocation = {
  id: string
  version: string
  definitionHash: string
  title: string
  signature: string
  parameters: Array<{ name: string; type: string; value: string }>
}

const sensitive = /pass(?:word|code)|secret|credential|authorization|authentication|bearer|token|cookie|storage.?state|api.?key|private.?key|one.?time.?code/i

/** Display only a bounded projection of the exact saved invocation, never compile or reconstruct it. */
export function displayInvocation(
  invocation: StepInvocation,
  definitions: readonly StepDefinitionOption[] = [],
  locatorNames: ReadonlyMap<string, string> = new Map(),
): DisplayedInvocation {
  const { step, inputs } = invocation
  const definition = definitions.find(item =>
    item.reference.id === step.id && item.reference.version === step.version &&
    item.reference.definitionHash === step.definitionHash)
  const protectedAction = sensitive.test(step.id) || Object.entries(inputs).some(([name, value]) =>
    /locator|target|selector|element/i.test(name) && typeof value === 'string' &&
    sensitive.test(locatorNames.get(value) ?? value))
  const parameters = Object.entries(inputs).map(([name, value]) => {
    const type = definition?.inputs.find(input => input.name === name)?.type ??
      (value === null ? 'null' : typeof value === 'object' ? 'structured' : typeof value)
    const hidden = sensitive.test(name) || sensitive.test(type) ||
      ['environment-ref', 'stored-value-ref', 'artifact-ref', 'reviewed-extension-ref'].includes(type) ||
      (protectedAction && type !== 'locator' && !/locator|target|selector|element/i.test(name))
    let text: string
    if (hidden) text = 'Hidden value'
    else if (value === undefined || value === '') text = 'Not set'
    else if (typeof value === 'string') {
      const resolved = locatorNames.get(value) ?? value
      // URLs can contain credentials, private query values or fragments.
      try {
        const url = new URL(resolved, 'https://relative.invalid')
        text = url.username || url.password || url.search || url.hash ? 'URL with private components' : resolved
      } catch { text = resolved }
      if (text.length > 500) text = text.slice(0, 500) + '…'
    } else if (value === null || typeof value === 'number' || typeof value === 'boolean') text = String(value)
    else text = 'Structured input'
    return { name, type, value: text }
  })
  return {
    id: step.id, version: step.version, definitionHash: step.definitionHash,
    title: definition?.title ?? step.id,
    signature: step.id + '(' + (definition?.inputs ?? parameters).map(input => input.name + ': ' + input.type).join(', ') + ')',
    parameters,
  }
}
