import { expect, it } from 'vitest'
import { publicControlDestination, publicReadPath } from './verified-navigation'

it.each([
  ['/cart', true],
  ['/shop/my-cart', true],
  ['/basket/', true],
  ['/cart/add', false],
  ['/cart/checkout', false],
  ['/checkout', false],
  ['/account/cart', false],
  ['/cart?add=42', false],
  ['/cart#checkout', false],
])('a link may open a cart to read it, but not a cart command: %s', (address, allowed) => {
  expect(publicControlDestination(address)).toBe(allowed)
  // Actions on the cart page itself stay protected.
  expect(publicReadPath(URL.parse(address, 'https://shop.test')!.pathname)).toBe(false)
})
