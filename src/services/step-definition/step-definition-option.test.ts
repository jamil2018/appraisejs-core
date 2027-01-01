import { expect, it } from 'vitest'
import { createHumanStepDraft } from '@/lib/step-definition/action-draft-definition'
import { toStepDefinitionOption } from './step-definition-option'

it('projects named output types from the stored Action contract', () => {
  const draft = createHumanStepDraft()
  const definition = {
    ...draft,
    intent: { ...draft.intent, title: 'checkPrice', description: 'Checks a price' },
    inputs: [
      {
        name: 'product',
        label: 'Product',
        description: 'Product name',
        type: 'string' as const,
        required: true,
        examples: [],
        aliases: [],
      },
    ],
    outputs: [{ name: 'actual', description: 'Observed price', type: 'number' as const, storable: true }],
  }
  const option = toStepDefinitionOption(definition)
  expect(option.outputs).toEqual([{ name: 'actual', description: 'Observed price', type: 'number' }])
  expect(option.inputs).toEqual([{ name: 'product', type: 'string', required: true }])
})
