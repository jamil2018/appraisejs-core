import { defineConfig } from '@playwright/test'
import base from './chat-journey.playwright.config'

if (!base.webServer || Array.isArray(base.webServer)) throw new Error('Expected an isolated Journey server.')

export default defineConfig({
  ...base,
  testMatch: ['journey-design.browser.ts'],
  use: { ...base.use, actionTimeout: 90_000, video: 'off', screenshot: 'off', trace: 'off' },
  webServer: {
    ...base.webServer,
    command: base.webServer.command + ' --controlled-design',
    env: {
      ...base.webServer.env,
      APPRAISE_JOURNEY_DESIGN_PROJECTS:
        '00000000-0000-4000-8000-000000000111,00000000-0000-4000-8000-000000000222,00000000-0000-4000-8000-000000000333',
    },
  },
})
