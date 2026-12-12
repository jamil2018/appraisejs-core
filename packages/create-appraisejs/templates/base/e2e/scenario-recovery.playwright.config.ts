import { defineConfig } from '@playwright/test'
import { isAbsolute, resolve } from 'node:path'

import config from '../playwright.config'

const root = process.env.APPRAISE_SCENARIO_REVIEW_FIXTURE
if (!root || !isAbsolute(root) || process.env.DATABASE_URL !== 'file:' + root + '/browser.db')
  throw new Error('Use the private scenario walkthrough fixture and its exact database.')

const webServer = config.webServer
if (!webServer || Array.isArray(webServer)) throw new Error('Expected the app server configuration.')
const port = Number(process.env.E2E_PORT)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use a private loopback port.')

export default defineConfig({
  ...config,
  testDir: '.',
  testMatch: 'scenario-recovery.browser.ts',
  webServer: {
    ...webServer,
    cwd: resolve(import.meta.dirname, '..'),
    command: process.execPath + ' node_modules/next/dist/bin/next start --hostname 127.0.0.1 -p ' + port,
    reuseExistingServer: false,
    env: { ...webServer.env, APPRAISE_GITHUB_CLI_ENABLED: '0', CODEX_HOME: resolve(root, 'inactive-codex') },
  },
})
