import type { StepDefinition } from '../../../packages/cucumber-runtime/src/step-definitions/index'
import { canonicalOperationJson as canonicalStepDefinitionJson } from '../../../packages/cucumber-runtime/src/canonical-json'
import {
  generateStepDefinitionContract,
  generateStepDefinitionHandlerBoilerplate,
} from '../../../packages/cucumber-runtime/src/step-definitions/artifact-contract'

// Keep private expectations beside the input row in the editor, and out of published definitions.
type Agent = StepDefinition['agent']
type Trial = Agent['examples'][number] & { expected?: Record<string, unknown> }
export type DraftDefinition = Omit<StepDefinition, 'agent'> & { agent: Omit<Agent, 'examples'> & { examples: Trial[] } }
export type TrialExample = Pick<Trial, 'inputs' | 'expected'>

export function definitionOnly(definition: DraftDefinition): StepDefinition {
  const { agent } = definition
  return {
    ...definition,
    agent: { ...agent, examples: agent.examples.map(({ intent, inputs }) => ({ intent, inputs })) },
  }
}

export function restoreExpectations(definition: DraftDefinition, trials?: TrialExample[]): DraftDefinition {
  if (!definition.outputs.length || !trials?.length) return definition
  const examples = definition.agent.examples.map((example, index) => {
    const trial = trials[index]
    if (!trial?.expected || canonicalStepDefinitionJson(example.inputs) !== canonicalStepDefinitionJson(trial.inputs))
      return example
    return { ...example, expected: trial.expected }
  })
  return { ...definition, agent: { ...definition.agent, examples } }
}

export function editReturnField(
  definition: DraftDefinition,
  index: number,
  next: DraftDefinition['outputs'][number] | null,
) {
  const outputs = [...definition.outputs]
  const [previous] = outputs.splice(index, 1, ...(next ? [next] : []))
  const examples = definition.agent.examples.map(example => {
    if (!previous || !example.expected) return example
    const expected = { ...example.expected }
    const existing = expected[previous.name]
    delete expected[previous.name]
    if (next?.type === previous.type && existing !== undefined && !Object.hasOwn(expected, next.name))
      expected[next.name] = existing
    return Object.keys(expected).length ? { ...example, expected } : { intent: example.intent, inputs: example.inputs }
  })
  return { ...definition, outputs, agent: { ...definition.agent, examples } }
}
export type SetDefinition = (update: (current: DraftDefinition) => DraftDefinition) => void
export type PatchDefinition = (patch: Partial<DraftDefinition>) => void

export function canonicalDraftDefinitionJson(definition: DraftDefinition) {
  return canonicalStepDefinitionJson(definition)
}

const searchStopWords = new Set(['and', 'for', 'from', 'into', 'that', 'the', 'this', 'with'])

export function stepDefinitionIdFromTitle(title: string) {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `custom.${slug || 'untitled'}`
}

function deriveStepSearchTerms(definition: DraftDefinition) {
  const phrases = [definition.intent.title, definition.intent.description, definition.human.signature]
  const words = phrases
    .join(' ')
    .toLowerCase()
    .match(/[a-z0-9]+/g)
  return [
    ...new Set(words?.filter(word => word.length >= 3 && word.length <= 100 && !searchStopWords.has(word)) ?? []),
  ].slice(0, 40)
}

export function applyManagedStepMetadata(definition: DraftDefinition): DraftDefinition {
  const isVersionDraft = Boolean(definition.lifecycle.supersedes)
  const id = isVersionDraft ? definition.identity.id : stepDefinitionIdFromTitle(definition.intent.title)
  const version = isVersionDraft ? definition.identity.version : '1'
  const title = definition.intent.title.trim()
  const description = definition.intent.description.trim() || title
  const runtime =
    definition.execution.kind === 'reviewed-extension' || definition.execution.kind === 'operation'
      ? definition.execution.runtime
      : 'node'
  return {
    ...definition,
    identity: { ...definition.identity, id, version },
    intent: {
      ...definition.intent,
      description,
      capabilities: [runtime],
      searchTerms: deriveStepSearchTerms(definition),
    },
    agent: {
      summary: title,
      usageGuidance: description,
      examples: definition.agent.examples.map(example => ({
        ...example,
        intent: title,
      })),
    },
    inputs: definition.inputs.map(input => ({
      ...input,
      description: input.description.trim() || `The ${readableInputName(input.name)}.`,
    })),
    human: { ...definition.human, groupId: definition.human.groupId.trim() || 'custom' },
    execution:
      definition.execution.kind === 'reviewed-extension'
        ? { ...definition.execution, extensionId: id, extensionVersion: version }
        : definition.execution,
  }
}

function readableInputName(name: string) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase()
}

// Older consumers still require a unique binding pattern for each published version.
export function withFunctionSignature(definition: DraftDefinition): DraftDefinition {
  const { inputs, human, intent, identity } = definition
  const title = intent.title.trim()
  const signature = title
    ? [
        title.replace(/[^A-Za-z0-9_]+/g, ' '),
        'v' + identity.version,
        ...inputs.map(input => '{' + input.name + '}'),
      ].join(' ')
    : ''
  return {
    ...definition,
    human: {
      ...human,
      signature,
      parameterBindings: inputs.map(({ name }) => ({ placeholder: name, input: name })),
    },
  }
}

function namedPlaceholders(signature: string) {
  return [...signature.matchAll(/\{([a-z][a-zA-Z0-9-]*)\}/g)].map(match => match[1]!)
}

export function functionProblem(definition: DraftDefinition, originalTitle?: string) {
  const { intent, inputs, outputs, human } = definition
  if (intent.title && intent.title !== originalTitle && !/^[A-Za-z][A-Za-z0-9_]*$/.test(intent.title))
    return 'Start the function name with a letter and use only letters, numbers and underscores.'
  for (const fields of [inputs, outputs]) {
    if (fields.some(({ name }) => !/^[a-z][a-zA-Z0-9-]*$/.test(name)))
      return 'Start each field name with a lowercase letter and use letters, numbers or hyphens.'
    if (new Set(fields.map(field => field.name)).size !== fields.length)
      return 'Use a different name for each parameter and for each return field.'
  }
  if (human.signature.length > 2000) return 'Shorten the function or parameter names.'
  return ''
}

export function defaultStepInputExampleValue(input: DraftDefinition['inputs'][number]): unknown {
  if (input.type === 'number') return 1
  if (input.type === 'boolean') return true
  if (input.type === 'json') return { example: true }
  if (input.type === 'locator') return 'Primary action'
  if (input.type === 'environment-ref') return 'Local development'
  if (input.type === 'stored-value-ref') return 'savedValue'
  if (input.type === 'artifact-ref') return 'artifact-1'
  if (input.type === 'reviewed-extension-ref') return 'extension-1'
  return `Example ${readableInputName(input.label || input.name) || 'value'}`
}

function reconcileAgentExampleInputs(
  definition: DraftDefinition,
  inputs: DraftDefinition['inputs'],
): DraftDefinition['agent']['examples'] {
  return definition.agent.examples.map(example => ({
    ...example,
    inputs: Object.fromEntries(
      inputs.map(input => [
        input.name,
        Object.hasOwn(example.inputs, input.name) ? example.inputs[input.name] : defaultStepInputExampleValue(input),
      ]),
    ),
  }))
}

export function reconcileNamedInputs(definition: DraftDefinition, signature: string): DraftDefinition {
  const placeholders = [...new Set(namedPlaceholders(signature))]
  const existing = new Map(definition.inputs.map(input => [input.name, input]))
  const inputs = placeholders.map(
    name =>
      existing.get(name) ?? {
        name,
        label: name,
        description: '',
        type: 'string' as const,
        required: true,
        examples: [],
        aliases: [],
      },
  )
  return {
    ...definition,
    inputs,
    agent: {
      ...definition.agent,
      examples: reconcileAgentExampleInputs(definition, inputs),
    },
    human: {
      ...definition.human,
      signature,
      parameterBindings: placeholders.map(name => ({ placeholder: name, input: name })),
    },
  }
}

type Parameter = DraftDefinition['inputs'][number]

export function newParameter(name: string, type: Parameter['type'] = 'string'): Parameter {
  return { name, label: name, description: '', type, required: true, examples: [], aliases: [] }
}

// Keep each trial value attached to its row even when two names temporarily coincide during editing.
// Temporary keys never leave the editor because invalid definitions cannot be saved.
function exampleKey(inputs: Parameter[], index: number) {
  const name = inputs[index]!.name
  return inputs.findIndex(item => item.name === name) === index ? name : '#' + index
}

function isPlaceholder(old: Parameter, input: Parameter, value: unknown) {
  return old.name !== input.name && input.type === 'string' && value === defaultStepInputExampleValue(old)
}

export function editParameter(definition: DraftDefinition, index: number, next: Parameter | null): DraftDefinition {
  const inputs = [...definition.inputs]
  inputs.splice(index, 1, ...(next ? [next] : []))
  const examples = definition.agent.examples.map(example => ({
    ...example,
    inputs: Object.fromEntries(
      inputs.map((input, i) => {
        const previousIndex = !next && i >= index ? i + 1 : i
        const old = definition.inputs[previousIndex]
        const key = old && exampleKey(definition.inputs, previousIndex)
        const value =
          old?.type === input.type &&
          key !== undefined &&
          Object.hasOwn(example.inputs, key) &&
          !isPlaceholder(old, input, example.inputs[key])
            ? example.inputs[key]
            : defaultStepInputExampleValue(input)
        return [exampleKey(inputs, i), value]
      }),
    ),
  }))
  return withFunctionSignature({ ...definition, inputs, agent: { ...definition.agent, examples } })
}

export function createHumanStepDraft(now = new Date().toISOString()): DraftDefinition {
  const emptyHash = `sha256:${'0'.repeat(64)}` as const
  return {
    schemaVersion: '1',
    identity: { id: 'custom.untitled', version: '1', status: 'draft' },
    provenance: { creationMethod: 'human-form', createdBy: 'local-user', createdAt: now },
    intent: {
      title: '',
      description: '',
      capabilities: ['browser'],
      searchTerms: [],
      examples: ['Describe one intended use.'],
    },
    inputs: [],
    outputs: [],
    human: {
      signature: '',
      keywordCompatibility: ['When'],
      parameterBindings: [],
      groupId: 'custom',
    },
    agent: {
      summary: 'Perform the reusable behavior.',
      usageGuidance: 'Use when this exact reusable behavior is required.',
      examples: [{ intent: 'Use the reusable behavior', inputs: {} }],
    },
    execution: {
      kind: 'reviewed-extension',
      extensionId: 'custom.untitled',
      extensionVersion: '1',
      exportName: 'handler',
      sourceHash: emptyHash,
      compiledHash: emptyHash,
      runtime: 'browser',
    },
    lifecycle: {},
  }
}

/** The values "Try it" runs the action with. */
export function draftExamples(definition: DraftDefinition) {
  return definition.agent.examples.map(({ inputs, expected }, index) =>
    definition.outputs.length
      ? { name: 'Test case ' + (index + 1), inputs, expected: expected ?? {} }
      : { name: 'Example ' + (index + 1), inputs },
  )
}

export function draftContractSource(definition: DraftDefinition) {
  return generateStepDefinitionContract(definition)
}

export { generateStepDefinitionHandlerBoilerplate as draftHandlerBoilerplate }
