import { defineConfig } from '@playwright/test'
import base from './native-run-review.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Expected isolated app server.')
export default defineConfig({
  ...base,
  testMatch: ['native-playwright-credential.browser.ts'],
  webServer: {
    ...base.webServer,
    env: {
      ...base.webServer.env,
      APPRAISE_ENGINE_NATIVE_MANAGED_POLICY: '1',
      APPRAISE_ENGINE_NATIVE_CREDENTIAL_QUALIFICATION: '1',
    },
  },
})
