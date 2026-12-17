import { expect, it } from 'vitest'
import { journeyDisplayTitle } from './journey-display-title'

it.each([
  ['Test inventory at http://127.0.0.1:4415/inventory. Check that Show stock is visible.', 'Inventory tests'],
  ['Check https://example.invalid/cart with a guest', 'Verify with a guest'],
  ['https://example.invalid/', 'Quality Journey'],
  ['Sign in!\nSign out.', 'Sign in'],
])('formats a short Journey heading from %s', (brief, title) => {
  expect(journeyDisplayTitle(brief)).toBe(title)
})
