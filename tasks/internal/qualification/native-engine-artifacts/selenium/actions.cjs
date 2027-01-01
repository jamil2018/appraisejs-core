const { By, until } = require('selenium-webdriver')
const assert = require('node:assert/strict')

async function openCheckout(driver, baseURL) {
  await driver.get(new URL('/checkout', baseURL).href)
}
async function assertFreeShipping(driver) {
  const shipping = await driver.wait(until.elementLocated(By.css('[data-testid="shipping"]')), 5000)
  assert.equal(await shipping.getText(), 'Free')
}
module.exports = { openCheckout, assertFreeShipping }
