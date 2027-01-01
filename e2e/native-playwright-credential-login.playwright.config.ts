import { defineConfig } from '@playwright/test'
import base from './native-playwright-credential.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Expected isolated app server.')
export default defineConfig({
  ...base,
  testMatch: ['native-playwright-credential-login.browser.ts'],
  webServer: {
    ...base.webServer,
    env: {
      ...base.webServer.env,
      APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION: '1',
    },
  },
})
