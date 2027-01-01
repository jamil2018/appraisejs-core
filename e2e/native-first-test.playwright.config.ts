import { defineConfig } from '@playwright/test'
import base from './native-run-review.playwright.config'

export default defineConfig({ ...base, testMatch: ['native-first-test.browser.ts'] })
