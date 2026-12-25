import type { CollaborationRecord } from './contracts'

type Step = Extract<CollaborationRecord, { kind: 'test-case' }>['payload']['steps'][number]
type RewritableStep = Pick<Step, 'gherkinStep' | 'invocation' | 'parameters'>

function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === 'string') return replace(value)
  if (Array.isArray(value)) return value.map(item => mapStrings(item, replace))
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, replace)]))
  return value
}

/**
 * Steps name a saved locator by its database id, which only exists on the machine that authored it.
 * Shared records carry the portable id instead, and receiving turns it back into the local one.
 */
export function replaceStepReferences<T extends RewritableStep>(step: T, replacements: ReadonlyMap<string, string>): T {
  const used = new Map<string, string>()
  const replaceExact = (text: string) => {
    const replacement = replacements.get(text)
    if (replacement) used.set(text, replacement)
    return replacement ?? text
  }
  const inputs = mapStrings(step.invocation.inputs, replaceExact) as T['invocation']['inputs']
  const parameters = step.parameters.map(parameter => ({
    ...parameter,
    value: mapStrings(parameter.value, replaceExact) as typeof parameter.value,
  }))
  if (!used.size) return step
  // The readable sentence repeats the same ids inside longer text.
  const replaceWithin = (text: string) => [...used].reduce((result, [from, to]) => result.replaceAll(from, to), text)
  return {
    ...step,
    gherkinStep: replaceWithin(step.gherkinStep),
    parameters,
    invocation: {
      ...step.invocation,
      inputs,
      ...(step.invocation.presentation
        ? { presentation: mapStrings(step.invocation.presentation, replaceWithin) as T['invocation']['presentation'] }
        : {}),
    },
  }
}
