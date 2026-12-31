const { test } = require('node:test')
const { Builder } = require('selenium-webdriver')
const chrome = require('selenium-webdriver/chrome')
const { openCheckout, assertFreeShipping } = require('./actions.cjs')

test('shipping-50: Free shipping from $50', async t => {
  const options = new chrome.Options().addArguments('--headless=new', '--disable-dev-shm-usage')
  if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN)
  const builder = new Builder().forBrowser('chrome').setChromeOptions(options)
  if (process.env.CHROMEDRIVER_PATH) builder.setChromeService(new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH))
  const driver = await builder.build()
  try {
    await driver.manage().setTimeouts({ pageLoad: 10000 })
    await t.test('open-checkout', () => openCheckout(driver, process.env.APPRAISE_BASE_URL))
    await t.test('check-shipping', () => assertFreeShipping(driver))
  } finally {
    await driver.quit()
  }
})
