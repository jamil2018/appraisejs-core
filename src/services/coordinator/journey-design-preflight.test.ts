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

it('accepts criteria for named buttons and texts that an Excluded line also mentions', () => {
  const excluded = [
    'Stock changes other than Add one and Remove.',
    'Changing the price of 2 pens',
    'How Your cart is empty is translated',
  ]
  const named = { ...charter([add, remove]), scope: { included: [], excluded } }
  expect(checkCriteria(preview, named)).toEqual({ pages: [origin + '/shelf'], unsupported: [] })
})

it('names the page that can check every criterion', () => {
  expect(checkCriteria(preview, charter([add, remove]))).toEqual({ pages: [origin + '/shelf'], unsupported: [] })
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

it('checks each criterion on the page it names, and still reports a page nobody opened', () => {
  const open = (path: string, heading: string): [string, string, string] => [
    path,
    `Open ${path}.`,
    `“${heading}” appears.`,
  ]
  const heading = (name: string) => ({ role: 'heading', region: 'main', enabled: true, name })
  const shop = {
    ...preview,
    pages: [
      ...preview.pages,
      { path: '/cart/empty', observed: true, controls: [heading('Your cart is empty')] },
      { path: '/cart/full', observed: true, controls: [heading('Your cart is full')] },
    ],
  }
  const click: [string, string, string] = ['add', 'On /shelf, click “Add one” in the main area.', '“2 pens” appears.']
  const empty = open('/cart/empty', 'Your cart is empty')
  expect(checkCriteria(shop, charter([click, empty, open('/cart/full', 'Your cart is full')]))).toEqual({
    pages: ['/shelf', '/cart/empty', '/cart/full'].map(path => origin + path),
    unsupported: [],
  })
  expect(checkCriteria(shop, charter([click, empty, open('/cart/lost', 'Your cart is lost')])).unsupported).toEqual([
    { key: 'obligation:/cart/lost', statement: 'Open /cart/lost.' },
  ])
  // Exploration does not keep every text on a page. The browser looks for the approved text after approval.
  expect(checkCriteria(shop, charter([open('/cart/empty', 'Nothing here yet')])).unsupported).toEqual([])
  expect(checkCriteria(shop, charter([['vague', 'Open /cart/empty.', 'It works.']])).unsupported).toHaveLength(1)
})

it('accepts approved text with ordinary symbols, and says which text it cannot look for', () => {
  const total = (text: string): [string, string, string] => [
    text,
    'Click “Add one” in the main area.',
    `“${text}” appears.`,
  ]
  for (const text of ['Total: $25', '20% off', 'Step 1/3', 'Tea & cake + milk = €4.50', 'Home > Pens #7 [new]'])
    expect(checkCriteria(preview, charter([total(text)])).unsupported).toEqual([])
  for (const [text, reason] of [
    ['Sent to ann@shop.test', '@'],
    ['Order 1234567', 'long number'],
    ['Password: reset', '“Password”'],
  ])
    expect(checkCriteria(preview, charter([total(text), remove])).unsupported).toEqual([
      { key: 'obligation:' + text, statement: total(text)[1], reason: expect.stringContaining(reason) },
    ])
})
