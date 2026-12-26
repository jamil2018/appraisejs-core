import { defineConfig } from '@playwright/test'
import base from './journey-design.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw new Error('Expected an isolated Journey server.')
export default defineConfig({
  ...base,
  use: { ...base.use, navigationTimeout: 180_000 },
  testMatch: ['project-intelligence.browser.ts'],
  webServer: { ...base.webServer, timeout: 360_000, command: base.webServer.command + ' --intelligence' },
})
