const { defineConfig } = require('@playwright/test')
module.exports = defineConfig({
  testDir: '.',
  testMatch: 'checkout.spec.cjs',
  workers: 1,
  retries: 0,
  timeout: 15000,
  reporter: [['json', { outputFile: 'result.json' }]],
  use: {
    browserName: 'chromium',
    headless: true,
    ...(process.env.CHROME_BIN ? { launchOptions: { executablePath: process.env.CHROME_BIN } } : {}),
  },
})
