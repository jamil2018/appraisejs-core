import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

import {
  applyManagedStepMetadata,
  withFunctionSignature,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'
import {
  stepDefinitionSchema,
  stepValueSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

type DraftInput = DraftDefinition['inputs'][number]
type ExampleValue = DraftDefinition['agent']['examples'][number]['inputs'][string]

const inputTypes = ['string', 'number', 'boolean', 'json', 'locator'] as const
const outputTypes = ['string', 'number', 'boolean', 'json'] as const

const values = z.array(z.object({ name: z.string(), value: z.string().max(16_384) })).max(30)
const proposalSchema = z.object({
  runtime: z.enum(['node', 'browser']),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2_000),
  kind: z.enum(['does', 'checks']),
  inputs: z.array(z.object({ name: z.string(), type: z.enum(inputTypes), description: z.string().max(1_000) })).max(30),
  outputs: z
    .array(z.object({ name: z.string(), type: z.enum(outputTypes), description: z.string().max(1_000) }))
    .max(20),
  examples: z.array(z.object({ inputs: values, expected: values })).max(20),
  code: z.string().min(1),
})
export type ActionProposal = z.infer<typeof proposalSchema>

const repairSchema = z.object({
  cause: z.string().trim().min(1).max(320),
  change: z.string().trim().min(1).max(320),
})

export type ActionRepair = z.infer<typeof repairSchema>

const moveSchema = z.object({
  next: z.enum(['ask', 'look', 'write', 'answer']),
  message: z.string().trim().max(8_000),
  choices: z.array(z.string().trim().min(1).max(200)).max(4),
  path: z.string().max(2_000),
  action: proposalSchema.nullable(),
  // An incomplete explanation must never discard runnable code or cause another provider request.
  repair: repairSchema.optional().catch(undefined),
})
export type ActionAgentMove = z.infer<typeof moveSchema>

const text = { type: 'string' }
const list = (items: object) => ({ type: 'array', items })
const object = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

/** The same shape for the providers. All three take it, so it only uses what the strictest of them allows. */
export const actionAgentMoveSchema = object({
  next: { type: 'string', enum: moveSchema.shape.next.options },
  message: text,
  choices: list(text),
  path: text,
  action: {
    anyOf: [
      object({
        runtime: { type: 'string', enum: proposalSchema.shape.runtime.options },
        title: text,
        description: text,
        kind: { type: 'string', enum: proposalSchema.shape.kind.options },
        inputs: list(object({ name: text, type: { type: 'string', enum: inputTypes }, description: text })),
        outputs: list(object({ name: text, type: { type: 'string', enum: outputTypes }, description: text })),
        examples: list(
          object({
            inputs: list(object({ name: text, value: text })),
            expected: list(object({ name: text, value: text })),
          }),
        ),
        code: text,
      }),
      { type: 'null' },
    ],
  },
})

/** Ask for the explanation only when there is a real failure to diagnose. */
export const actionAgentRepairSchema = object({
  ...actionAgentMoveSchema.properties,
  repair: object({ cause: text, change: text }),
})

export function readActionAgentMove(reply: string): ActionAgentMove | { problem: string } {
  let value: unknown
  try {
    value = JSON.parse(reply)
  } catch {
    return { problem: 'The reply was not one JSON object.' }
  }
  const move = moveSchema.safeParse(value)
  if (!move.success) {
    const { message, path } = move.error.issues[0]!
    return { problem: `${path.join('.') || 'The reply'}: ${message}` }
  }
  if (move.data.next === 'write' && !move.data.action) return { problem: 'A "write" needs an action.' }
  if (move.data.next !== 'look' && !move.data.message) return { problem: 'The message is empty.' }
  return move.data
}

const readers: Partial<Record<DraftInput['type'], (value: string) => ExampleValue | undefined>> = {
  number: value => (value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined),
  boolean: value => (value === 'true' ? true : value === 'false' ? false : undefined),
  json: value => {
    try {
      return JSON.parse(value) as ExampleValue
    } catch {
      return undefined
    }
  },
}

function fieldValues(
  entries: ActionProposal['examples'][number]['inputs'],
  fields: Pick<DraftInput, 'name' | 'type'>[],
  side: string,
) {
  const byName = new Map(entries.map(({ name, value }) => [name, value]))
  if (byName.size !== entries.length || entries.length !== fields.length)
    throw new Error('Supply each ' + side + ' exactly once per test case.')
  return Object.fromEntries(
    fields.map(({ name, type }) => {
      const raw = byName.get(name)
      const value = raw === undefined ? undefined : (readers[type] ?? String)(raw)
      if (value === undefined || !stepValueSchema.safeParse(value).success)
        throw new Error('Each test needs a valid ' + type + ' for ' + side + ' "' + name + '".')
      return [name, value]
    }),
  )
}

function proposedTests(base: DraftDefinition, proposal: ActionProposal, inputs: DraftInput[]) {
  const typed = proposal.outputs.length > 0
  if (typed && !proposal.examples.length)
    throw new Error('Generate test inputs and expected outputs for this function.')
  const examples = proposal.examples.length ? proposal.examples : [{ inputs: [], expected: [] }]
  const tests = examples.map(example => {
    const supplied = fieldValues(example.inputs, inputs, 'input')
    const expected = fieldValues(example.expected, proposal.outputs, 'expected output')
    return { intent: proposal.title, inputs: supplied, ...(typed ? { expected } : {}) }
  })
  if (!typed) return tests
  for (const [index, test] of tests.entries()) {
    if (tests.slice(0, index).some(other => isDeepStrictEqual(test.inputs, other.inputs)))
      throw new Error('Use distinct inputs for each unit test.')
  }
  preserveTests(base, tests)
  return tests
}

function preserveTests(base: DraftDefinition, tests: DraftDefinition['agent']['examples']) {
  // Repairs may add coverage. They cannot remove an existing test or rewrite its answer.
  for (const saved of base.agent.examples) {
    if (!saved.expected || !Object.keys(saved.expected).length) continue
    const found = tests.find(test => isDeepStrictEqual(test.inputs, saved.inputs))
    if (
      !found ||
      Object.entries(saved.expected).some(([name, value]) => !isDeepStrictEqual(found.expected?.[name], value))
    )
      throw new Error(
        'Keep all existing test inputs and expected outputs unchanged. Fix the implementation or ask the person to review the test.',
      )
  }
}

/** Preserve a person's specialist input type when the agent revises its description. */
function describedInput(input: DraftInput, proposed: ActionProposal['inputs'][number]): DraftInput {
  const keepType = !inputTypes.some(type => type === input.type)
  return { ...input, description: proposed.description, type: keepType ? input.type : proposed.type }
}

function proposedInputs(base: DraftDefinition, proposal: ActionProposal): DraftDefinition['inputs'] {
  const existing = new Map(base.inputs.map(input => [input.name, input]))
  const omittedSpecialist = base.inputs.find(
    input => !inputTypes.some(type => type === input.type) && !proposal.inputs.some(item => item.name === input.name),
  )
  if (omittedSpecialist)
    throw new Error(`Keep the existing ${omittedSpecialist.type} input "${omittedSpecialist.name}".`)
  return proposal.inputs.map(item =>
    describedInput(
      existing.get(item.name) ?? {
        name: item.name,
        label: item.name,
        description: '',
        type: item.type,
        required: true,
        examples: [],
        aliases: [],
      },
      item,
    ),
  )
}

function keywords(current: DraftDefinition['human']['keywordCompatibility'], kind: ActionProposal['kind']) {
  if (kind === 'checks') return ['Then' as const]
  return current.includes('Then') ? ['When' as const] : current
}

/** Puts the agent's action into the draft, or says what is wrong with it in words the agent can act on. */
export function applyActionProposal(
  base: DraftDefinition,
  proposal: ActionProposal,
): { definition: DraftDefinition } | { problem: string } {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(proposal.title) && proposal.title !== base.intent.title.trim()) {
    return {
      problem: 'Use a function name that starts with a letter and contains only letters, numbers or underscores.',
    }
  }
  if (base.execution.kind !== 'reviewed-extension') return { problem: 'A custom function needs its own handler.' }
  if (
    base.outputs.length &&
    (base.outputs.length !== proposal.outputs.length ||
      base.outputs.some(field => !proposal.outputs.some(item => item.name === field.name && item.type === field.type)))
  ) {
    return { problem: 'This action already declares returns. Preserve their names and types.' }
  }
  try {
    const inputs = proposedInputs(base, proposal)
    const outputs = proposal.outputs.map(item => ({
      storable: false,
      ...base.outputs.find(output => output.name === item.name),
      ...item,
      description: item.description.trim() || item.name,
    }))
    const examples = proposedTests(base, proposal, inputs)
    const definition = applyManagedStepMetadata(
      withFunctionSignature({
        ...base,
        intent: { ...base.intent, title: proposal.title, description: proposal.description },
        inputs,
        outputs,
        execution: { ...base.execution, runtime: proposal.runtime },
        human: { ...base.human, keywordCompatibility: keywords(base.human.keywordCompatibility, proposal.kind) },
        agent: {
          ...base.agent,
          examples,
        },
      }),
    )
    const checked = stepDefinitionSchema.safeParse(definition)
    return checked.success ? { definition } : { problem: checked.error.issues[0]!.message }
  } catch (error) {
    return { problem: (error as Error).message }
  }
}
