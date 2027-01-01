const { expect } = require('@playwright/test')

async function openCheckout(page, baseURL) {
  await page.goto(new URL('/checkout', baseURL).href)
}
async function assertFreeShipping(page) {
  await expect(page.getByTestId('shipping')).toHaveText('Free')
}
module.exports = { openCheckout, assertFreeShipping }
