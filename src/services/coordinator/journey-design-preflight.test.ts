import { expect, it } from 'vitest'
import { checkCriteria } from './journey-design-preflight'

const origin = 'https://shop.test'
const button = (name: string) => ({ role: 'button', region: 'main', enabled: true, name })
const preview = {
  environmentId: 'env',
  origin,
  recheck: true as const,
  pages: [
    { path: '/', observed: true, controls: [button('Browse')] },
    { path: '/shelf', observed: true, controls: [button('Add one'), button('Remove'), button('Check stock')] },
  ],
}
function charter(criteria: [id: string, action: string, outcome: string][], extra: string[] = []) {
  return {
    requirements: [{ requirementId: 'cart', statement: 'A shopper can change the cart.' }],
    obligations: criteria.map(([obligationId, statement, outcome]) => ({
      obligationId,
      caseType: 'CORE',
      requirementId: 'cart',
      statement,
      acceptanceSignals: [outcome],
    })),
    acceptanceSignals: [...criteria.map(([, , outcome]) => outcome), ...extra],
  }
}
const add: [string, string, string] = ['add', 'Click “Add one” in the main area.', '“2 pens” appears.']
const remove: [string, string, string] = ['remove', 'Click “Remove” in the main area.', '“Your cart is empty” appears.']

it('names the page that can check every criterion', () => {
  expect(checkCriteria(preview, charter([add, remove]))).toEqual({ page: origin + '/shelf', unsupported: [] })
})

it('lists only the criteria that need another address, wherever they appear in the charter', () => {
  const empty: [string, string, string] = ['empty', 'Open /shelf/empty.', 'The cart is empty.']
  const full: [string, string, string] = ['full', 'Open /shelf/full and compare the total.', 'The total is $12.00.']
  expect(checkCriteria(preview, charter([empty, add, full, remove])).unsupported).toEqual([
    { key: 'obligation:empty', statement: 'Open /shelf/empty.' },
    { key: 'obligation:full', statement: 'Open /shelf/full and compare the total.' },
  ])
})

it('keeps the page with the most checkable criteria instead of the page of the first one', () => {
  const browse: [string, string, string] = ['browse', 'Click “Browse” in the main area.', '“All pens” appears.']
  expect(checkCriteria(preview, charter([browse, add, remove])).unsupported.map(item => item.key)).toEqual([
    'obligation:browse',
  ])
})

it('reports a charter-wide result that no criterion covers', () => {
  expect(checkCriteria(preview, charter([add], ['The order email arrives.'])).unsupported).toEqual([
    { key: undefined, statement: 'The order email arrives.' },
  ])
})

it('counts only visible content on a protected page, where the browser refuses actions', () => {
  const cart = { ...preview, pages: [{ ...preview.pages[1], path: '/cart' }] }
  const visible: [string, string, string] = [
    'visible',
    'See the Check stock button.',
    'The Check stock button is visible.',
  ]
  expect(checkCriteria(cart, charter([add, visible])).unsupported.map(item => item.key)).toEqual(['obligation:add'])
})
