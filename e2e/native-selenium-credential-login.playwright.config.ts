import { defineConfig } from '@playwright/test'
import base from './native-selenium-credential.playwright.config'
if (!base.webServer || Array.isArray(base.webServer)) throw Error('Expected isolated app server.')
export default defineConfig({
  ...base,
  testMatch: ['native-selenium-credential-login.browser.ts'],
  webServer: {
    ...base.webServer,
    env: {
      ...base.webServer.env,
      APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION: '1',
    },
  },
})
