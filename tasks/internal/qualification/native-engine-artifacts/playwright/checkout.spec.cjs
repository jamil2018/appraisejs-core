const { test } = require('@playwright/test')
const { openCheckout, assertFreeShipping } = require('./actions.cjs')

test('shipping-50: Free shipping from $50', async ({ page }) => {
  await test.step('open-checkout', () => openCheckout(page, process.env.APPRAISE_BASE_URL))
  await test.step('check-shipping', () => assertFreeShipping(page))
})
