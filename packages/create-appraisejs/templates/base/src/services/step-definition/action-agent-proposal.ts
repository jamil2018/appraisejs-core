import { z } from 'zod'

import {
  applyManagedStepMetadata,
  reconcileNamedInputs,
  sentenceProblem,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'
import { stepDefinitionSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

type DraftInput = DraftDefinition['inputs'][number]
type ExampleValue = DraftDefinition['agent']['examples'][number]['inputs'][string]

const inputTypes = ['string', 'number', 'boolean', 'json', 'locator'] as const

const proposalSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2_000),
  sentence: z.string().trim().min(1).max(2_000),
  kind: z.enum(['does', 'checks']),
  inputs: z.array(z.object({ name: z.string(), type: z.enum(inputTypes), description: z.string().max(1_000) })).max(30),
  examples: z.array(z.array(z.object({ input: z.string(), value: z.string() }))).max(5),
  code: z.string().min(1),
})
export type ActionProposal = z.infer<typeof proposalSchema>

const moveSchema = z.object({
  next: z.enum(['ask', 'look', 'write', 'answer']),
  message: z.string().trim().max(8_000),
  choices: z.array(z.string().trim().min(1).max(200)).max(4),
  path: z.string().max(2_000),
  action: proposalSchema.nullable(),
  summary: z.string().trim().max(4_000),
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
        title: text,
        description: text,
        sentence: text,
        kind: { type: 'string', enum: proposalSchema.shape.kind.options },
        inputs: list(object({ name: text, type: { type: 'string', enum: inputTypes }, description: text })),
        examples: list(list(object({ input: text, value: text }))),
        code: text,
      }),
      { type: 'null' },
    ],
  },
  summary: text,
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
  boolean: value => ({ true: true, false: false })[value.trim().toLowerCase()],
  json: value => {
    try {
      return JSON.parse(value) as ExampleValue
    } catch {
      return undefined
    }
  },
}

function exampleInputs(example: ActionProposal['examples'][number], inputs: DraftInput[]) {
  const given = new Map(example.map(({ input, value }) => [input, value]))
  return Object.fromEntries(
    inputs.map(({ name, type }) => {
      const written = given.get(name)
      const value = written === undefined ? undefined : (readers[type] ?? String)(written)
      if (value === undefined) throw new Error(`Every example needs a ${type} for "${name}".`)
      return [name, value]
    }),
  )
}

/** Types the agent can't choose, such as a stored value, stay as the person set them. */
function describedInput(input: DraftInput, proposed: ActionProposal['inputs']): DraftInput {
  const match = proposed.find(({ name }) => name === input.name)
  if (!match) throw new Error(`Describe the input "${input.name}" from the sentence.`)
  const keepType = !inputTypes.some(type => type === input.type)
  return { ...input, description: match.description, type: keepType ? input.type : match.type }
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
  const problem = sentenceProblem(proposal.sentence)
  if (problem) return { problem }
  try {
    const named = reconcileNamedInputs(base, proposal.sentence)
    const inputs = named.inputs.map(input => describedInput(input, proposal.inputs))
    const examples = proposal.examples.length ? proposal.examples : [[]]
    const definition = applyManagedStepMetadata({
      ...named,
      intent: { ...named.intent, title: proposal.title, description: proposal.description },
      inputs,
      human: { ...named.human, keywordCompatibility: keywords(named.human.keywordCompatibility, proposal.kind) },
      agent: {
        ...named.agent,
        examples: examples.map(example => ({ intent: proposal.title, inputs: exampleInputs(example, inputs) })),
      },
    })
    const checked = stepDefinitionSchema.safeParse(definition)
    return checked.success ? { definition } : { problem: checked.error.issues[0]!.message }
  } catch (error) {
    return { problem: (error as Error).message }
  }
}
