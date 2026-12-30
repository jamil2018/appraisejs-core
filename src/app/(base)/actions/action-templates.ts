import {
  reconcileNamedInputs,
  updateStepInputType,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'

export type ActionTemplate = {
  label: string
  path: string
  code: string
  apply: (definition: DraftDefinition) => DraftDefinition
}

function describe(
  definition: DraftDefinition,
  { title, signature, keyword }: { title: string; signature: string; keyword: 'When' | 'Then' },
) {
  const described = reconcileNamedInputs({ ...definition, intent: { ...definition.intent, title } }, signature)
  return { ...described, human: { ...described.human, keywordCompatibility: [keyword] } }
}

function withExample(definition: DraftDefinition, inputs: DraftDefinition['agent']['examples'][number]['inputs']) {
  const [example] = definition.agent.examples
  return { ...definition, agent: { ...definition.agent, examples: [{ ...example!, inputs }] } }
}

export const actionTemplates: ActionTemplate[] = [
  {
    label: 'Check a value on the page',
    path: '/products',
    code: `import { expect } from '@playwright/test'
import type { ActionHandler } from './contract.js'

// Checks the price shown for a product on the current page.
export const handler: ActionHandler = async ({ product, price }, { page }) => {
  const card = page.getByRole('listitem').filter({ hasText: product })
  const shown = await card.innerText()
  const amount = Number(/\\$([\\d.]+)/.exec(shown)?.[1])
  expect(amount).toBe(price)
  return {}
}
`,
    apply: definition => {
      const described = describe(definition, {
        title: 'Check a product price',
        signature: 'the price of {product} should be {price}',
        keyword: 'Then',
      })
      return withExample(updateStepInputType(described, 'price', 'number'), { product: 'Desk lamp', price: 42 })
    },
  },
  {
    label: 'Click something',
    path: '/products',
    code: `import type { ActionHandler } from './contract.js'

// Adds a product to the cart from the current page.
export const handler: ActionHandler = async ({ product }, { page }) => {
  const card = page.getByRole('listitem').filter({ hasText: product })
  await card.getByRole('button', { name: 'Add to cart' }).click()
  return {}
}
`,
    apply: definition =>
      withExample(
        describe(definition, {
          title: 'Add a product to the cart',
          signature: 'the product {product} is added to the cart',
          keyword: 'When',
        }),
        { product: 'Desk lamp' },
      ),
  },
]
