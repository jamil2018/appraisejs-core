import type { DraftDefinition } from '@/lib/step-definition/action-draft-definition'

/** A readable projection of the saved Action contract. These calls are illustrative, not executable exports. */
export type FunctionDefinition = {
  title: string
  reference: { id: string }
  inputs: ReadonlyArray<{ name: string; type: string; required: boolean }>
  outputs?: ReadonlyArray<{ name: string; type: string }>
}

const identifier = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/

export function functionName(value: Pick<FunctionDefinition, 'title' | 'reference'>): string {
  const title = value.title.trim()
  if (identifier.test(title)) return title
  const words = title.match(/[a-zA-Z0-9]+/g) ?? []
  if (!words.length)
    return (value.reference.id.split('.').at(-1) ?? 'action').replace(/[^a-zA-Z0-9_$]/g, '') || 'action'
  const [first, ...rest] = words
  const name = first!.toLowerCase() + rest.map(word => word[0]!.toUpperCase() + word.slice(1).toLowerCase()).join('')
  return /^[a-zA-Z_$]/.test(name) ? name : `action${name}`
}

function property(name: string) {
  return identifier.test(name) ? name : JSON.stringify(name)
}

export function functionReturnType(value: Pick<FunctionDefinition, 'outputs'>): string {
  const outputs = value.outputs ?? []
  return outputs.length ? `{ ${outputs.map(output => `${property(output.name)}: ${output.type}`).join(', ')} }` : 'void'
}

export function functionSignature(value: FunctionDefinition): string {
  const args = value.inputs
    .map(input => `${property(input.name)}${input.required ? '' : '?'}: ${input.type}`)
    .join(', ')
  const parameters = args ? 'input: { ' + args + ' }' : ''
  return `${functionName(value)}(${parameters}): ${functionReturnType(value)}`
}

function placeholder(type: string, name: string): string {
  if (type === 'number') return '1'
  if (type === 'boolean') return 'true'
  if (type === 'json') return '{}'
  if (type === 'locator') return '"Submit button"'
  if (name === 'path') return '"/items/42"'
  if (name === 'url') return '"https://example.com"'
  if (name === 'responseName') return '"itemResponse"'
  if (name.endsWith('Json')) return '"{}"'
  return JSON.stringify('<' + name + '>')
}

/** Only synthetic values are used. Stored example input values may contain private data. */
export function exampleUsage(value: FunctionDefinition, multiline = false): string {
  const args = value.inputs
    .filter(input => input.required)
    .map(input => `${property(input.name)}: ${placeholder(input.type, input.name)}`)
  const prefix = (value.outputs?.length ? 'const result = ' : '') + 'await ' + functionName(value)
  if (!args.length) return prefix + (value.inputs.length ? '({})' : '()')
  const inline = prefix + '({ ' + args.join(', ') + ' })'
  if (!multiline || (args.length === 1 && inline.length <= 46)) return inline
  return prefix + '({\n  ' + args.join(',\n  ') + '\n})'
}

export function draftSignature({ intent, identity, inputs, outputs }: DraftDefinition) {
  return functionSignature({ title: intent.title, reference: identity, inputs, outputs })
}
