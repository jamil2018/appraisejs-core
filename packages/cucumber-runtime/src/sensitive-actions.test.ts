import { expect, it } from 'vitest'
import { hardToUndo } from './sensitive-actions'
import { changeResultPage } from './verified-navigation'

it('marks orders, payments and deletions, but not ordinary changes', () => {
  const change = { method: 'POST', path: '/api/items' }
  expect(hardToUndo('Place order', change)).toBe(true)
  expect(hardToUndo('Continue', { method: 'POST', path: '/api/orders' })).toBe(true)
  expect(hardToUndo('Continue', { method: 'DELETE', path: '/api/items/7' })).toBe(true)
  expect(hardToUndo('Continue', { ...change, body: '{"action":"deleteEntry"}' })).toBe(true)
  expect(hardToUndo('Add to cart', { ...change, body: '{"product":"Payment diary"}' })).toBe(false)
  expect(hardToUndo('Remove filter', change)).toBe(false)
})

it('lets an allowed change open its confirmation, but no account page', () => {
  const opens = (path: string) => changeResultPage(new URL(path, 'https://shop.test'))
  for (const path of ['/cart', '/orders/1042', '/checkout/success', '/thank-you', '/en/order/confirmation'])
    expect(opens(path), path).toBe(true)
  for (const path of ['/account', '/admin/orders/1042/edit/all/now', '/settings', '/orders/1042?token=a#x'])
    expect(opens(path), path).toBe(false)
})
