import { defineConfig } from '@playwright/test'
import { isAbsolute, join, resolve } from 'node:path'

import config from '../playwright.config'

const root = process.env.APPRAISE_SAVED_PROPOSAL_FIXTURE
if (!root || !isAbsolute(root) || process.env.DATABASE_URL !== 'file:' + join(root, 'browser.db'))
  throw new Error('Use the private saved-proposal fixture and its exact database.')
const webServer = config.webServer
if (!webServer || Array.isArray(webServer)) throw new Error('Expected one local app server.')
const port = Number(process.env.E2E_PORT)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use a private loopback port.')

export default defineConfig({
  ...config,
  testDir: '.',
  testMatch: 'saved-scenario-proposal.browser.ts',
  webServer: {
    ...webServer,
    cwd: resolve(import.meta.dirname, '..'),
    command: process.execPath + ' node_modules/next/dist/bin/next start --hostname 127.0.0.1 -p ' + port,
    reuseExistingServer: false,
  },
})
