import { defineConfig } from '@playwright/test'
import base from './project-memory.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Isolated app required')
export default defineConfig({
  ...base,
  testMatch: ['agent-memory.browser.ts'],
  workers: 1,
  webServer: { ...base.webServer, command: base.webServer.command + ' --agent-memory' },
})
