import { describe, expect, it } from 'vitest'

import { createHumanStepDraft } from '@/lib/step-definition/action-draft-definition'
import { assertChatGptJourneySchema } from '@/services/coordinator/chatgpt-journey-schema'
import {
  actionAgentMoveSchema,
  actionAgentRepairSchema,
  applyActionProposal,
  readActionAgentMove,
  type ActionProposal,
} from './action-agent-proposal'

const proposal: ActionProposal = {
  title: 'checkProductPrice',
  description: 'Check the shown price for a product.',
  kind: 'checks',
  runtime: 'browser',
  inputs: [
    { name: 'product', type: 'string', description: 'Product name' },
    { name: 'price', type: 'number', description: 'Expected price' },
  ],
  outputs: [],
  examples: [
    {
      inputs: [
        { name: 'product', value: 'Desk lamp' },
        { name: 'price', value: '42' },
      ],
      expected: [],
    },
  ],
  code: 'export const handler = async () => ({})',
}

describe('AI Action function proposal', () => {
  it('fits the structured reply limits with nested unit tests', () => {
    expect(() => assertChatGptJourneySchema(actionAgentMoveSchema)).not.toThrow()
    expect(() => assertChatGptJourneySchema(actionAgentRepairSchema)).not.toThrow()
    expect(actionAgentRepairSchema.properties.repair).toMatchObject({ required: ['cause', 'change'] })
  })
  it('accepts a structured function without a sentence and derives the internal binding', () => {
    const move = readActionAgentMove(
      JSON.stringify({
        next: 'write',
        message: 'Wrote the function',
        choices: [],
        path: '',
        action: proposal,
      }),
    )
    expect(move).toMatchObject({ next: 'write', action: proposal })
    const result = applyActionProposal(createHumanStepDraft(), proposal)
    expect(result).toHaveProperty('definition')
    if (!('definition' in result)) return
    expect(result.definition.inputs.map(input => [input.name, input.type])).toEqual([
      ['product', 'string'],
      ['price', 'number'],
    ])
    expect(result.definition.human.signature).toBe('checkProductPrice v1 {product} {price}')
    expect(result.definition.human.parameterBindings).toEqual([
      { placeholder: 'product', input: 'product' },
      { placeholder: 'price', input: 'price' },
    ])
  })

  it('keeps specialist inputs when revising and refuses to erase existing returns', () => {
    const base = createHumanStepDraft()
    base.inputs = [
      {
        name: 'secret',
        label: 'Secret',
        description: 'A saved value.',
        type: 'stored-value-ref',
        required: true,
        examples: [],
        aliases: [],
      },
    ]
    const withSpecialist = applyActionProposal(base, {
      ...proposal,
      inputs: [...proposal.inputs, { name: 'secret', type: 'string', description: 'Use a saved value.' }],
      examples: [{ inputs: [...proposal.examples[0]!.inputs, { name: 'secret', value: 'savedValue' }], expected: [] }],
    })
    expect(withSpecialist).toHaveProperty('definition')
    if ('definition' in withSpecialist) expect(withSpecialist.definition.inputs[2].type).toBe('stored-value-ref')

    base.outputs = [{ name: 'token', description: 'Existing token', type: 'string', storable: true }]
    expect(applyActionProposal(base, proposal)).toMatchObject({
      problem: expect.stringContaining('already declares returns'),
    })
  })

  it('requires valid new function names but accepts an unchanged legacy title', () => {
    const bad = { ...proposal, title: 'Check product price' }
    expect(applyActionProposal(createHumanStepDraft(), bad)).toMatchObject({
      problem: expect.stringContaining('function name'),
    })
    const legacy = createHumanStepDraft()
    legacy.intent.title = bad.title
    expect(applyActionProposal(legacy, bad)).toHaveProperty('definition')
  })

  it('requires a matching expected value for every return field', () => {
    const result = applyActionProposal(createHumanStepDraft(), {
      ...proposal,
      outputs: [{ name: 'price', type: 'number', description: 'The price' }],
    })
    expect(result).toMatchObject({ problem: expect.stringContaining('expected output') })
  })

  it('checks structured expected values and rejects invalid, duplicated or missing fields', () => {
    const outputs: ActionProposal['outputs'] = [
      { name: 'flag', type: 'boolean', description: 'A flag' },
      { name: 'data', type: 'json', description: 'Information' },
    ]
    const expected = [
      { name: 'flag', value: 'false' },
      { name: 'data', value: '{"items":[0,null]}' },
    ]
    const apply = (fields: typeof expected) =>
      applyActionProposal(createHumanStepDraft(), {
        ...proposal,
        runtime: 'node',
        outputs,
        inputs: [],
        examples: [{ inputs: [], expected: fields }],
      })
    expect(apply(expected)).toMatchObject({
      definition: {
        execution: { runtime: 'node' },
        agent: { examples: [{ inputs: {}, expected: { flag: false, data: { items: [0, null] } } }] },
      },
    })
    expect(apply([expected[0]!, expected[0]!])).toHaveProperty('problem')
    expect(apply([{ name: 'flag', value: 'maybe' }, expected[1]!])).toHaveProperty('problem')
    expect(apply([expected[0]!, { name: 'data', value: '{' }])).toHaveProperty('problem')
    expect(apply([expected[0]!, { name: 'other', value: '{}' }])).toHaveProperty('problem')
    expect(apply([])).toHaveProperty('problem')
  })
})
