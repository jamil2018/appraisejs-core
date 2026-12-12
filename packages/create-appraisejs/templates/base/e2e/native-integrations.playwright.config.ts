import { defineConfig } from '@playwright/test'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import config from '../playwright.config'

const fixture = process.env.APPRAISE_NATIVE_GH_FIXTURE
if (!fixture || !isAbsolute(fixture) || !process.env.DATABASE_URL?.startsWith('file:/'))
  throw new Error('Set APPRAISE_NATIVE_GH_FIXTURE and DATABASE_URL to private, absolute paths.')

const webServer = config.webServer
if (!webServer || Array.isArray(webServer)) throw new Error('Expected the app’s standard local test server.')
export default defineConfig({
  ...config,
  testDir: '.',
  testMatch: 'native-integrations.browser.ts',
  webServer: {
    ...webServer,
    cwd: resolve(import.meta.dirname, '..'),
    reuseExistingServer: false,
    env: {
      ...webServer.env,
      PATH: [fixture, process.env.PATH].join(delimiter),
      APPRAISE_GITHUB_CLI_ENABLED: '1',
      APPRAISE_GITHUB_CLI_PATH: join(fixture, 'gh'),
    },
  },
})
