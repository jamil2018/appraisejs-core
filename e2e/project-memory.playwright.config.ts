import { defineConfig } from '@playwright/test'
import base from './journey-design.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Expected isolated Journey app')
export default defineConfig({
  ...base,
  use: { ...base.use, navigationTimeout: 240_000, actionTimeout: 150_000, viewport: { width: 1440, height: 1150 } },
  testMatch: ['project-memory.browser.ts'],
  webServer: {
    ...base.webServer,
    timeout: 420_000,
    command: base.webServer.command + ' --intelligence',
    env: { ...base.webServer.env, APPRAISE_PROJECT_MEMORY_PILOT: '1' },
  },
})
