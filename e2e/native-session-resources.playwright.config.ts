import { defineConfig } from '@playwright/test'
import base from './chat-journey.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Expected isolated app server.')
export default defineConfig({
  ...base,
  testMatch: ['native-session-resources.browser.ts'],
  use: { ...base.use, video: 'off', screenshot: 'off', trace: 'off' },
  webServer: {
    ...base.webServer,
    env: { ...base.webServer.env, APPRAISE_ENGINE_NATIVE_REVIEW: '1', APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS: '1' },
  },
})
