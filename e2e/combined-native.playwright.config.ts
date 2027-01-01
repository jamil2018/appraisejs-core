import { defineConfig } from '@playwright/test'
import base from './native-scenario-flow.playwright.config'

// The controlled proposal runs in a child of the test worker. Give it the same native mode as the app.
process.env.APPRAISE_ENGINE_NATIVE_REVIEW = '1'

export default defineConfig({ ...base, testMatch: ['combined-native.browser.ts'] })
