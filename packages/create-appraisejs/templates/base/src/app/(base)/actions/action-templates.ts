import {
  newParameter,
  withFunctionSignature,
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
  {
    title,
    description,
    inputs,
    keyword,
  }: { title: string; description: string; inputs: DraftDefinition['inputs']; keyword: 'When' | 'Then' },
) {
  return withFunctionSignature({
    ...definition,
    inputs,
    intent: { ...definition.intent, title, description },
    human: { ...definition.human, keywordCompatibility: [keyword] },
  })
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
        title: 'checkProductPrice',
        description: 'Check the displayed price of a product.',
        inputs: [newParameter('product'), newParameter('price', 'number')],
        keyword: 'Then',
      })
      return withExample(described, { product: 'Desk lamp', price: 42 })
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
          title: 'addProductToCart',
          description: 'Add a product to the cart from its listing.',
          inputs: [newParameter('product')],
          keyword: 'When',
        }),
        { product: 'Desk lamp' },
      ),
  },
]
