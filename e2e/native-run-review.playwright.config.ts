import { defineConfig } from '@playwright/test'
import base from './chat-journey.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Expected isolated app server.')
export default defineConfig({
  ...base,
  testMatch: ['native-run-review.browser.ts'],
  use: { ...base.use, video: 'off', screenshot: 'off', trace: 'off' },
  webServer: {
    ...base.webServer,
    env: {
      ...base.webServer.env,
      APPRAISE_ENGINE_NATIVE_REVIEW: '1',
      APPRAISE_NATIVE_FIXTURE_ORIGIN: 'http://127.0.0.1:43217',
    },
  },
})
