import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import base from '../playwright.config'

// This suite exercises the real Start actions with a disposable provider on every host.
const port = Number(process.env.E2E_PORT ?? 3200)
const baseURL = `http://127.0.0.1:${port}`
const database = (process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ??= join(tmpdir(), `chat-journey-${randomUUID()}.db`))
process.env.DATABASE_URL = `file:${database}`

export default defineConfig({
  ...base,
  expect: { ...base.expect, timeout: 60_000 },
  use: {
    ...base.use,
    baseURL,
    launchOptions: {
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX === '1' ? false : undefined,
    },
  },
  testDir: '.',
  testMatch: [
    'project-chat-journey-start.browser.ts',
    'chat-first-checkout-pilot.spec.ts',
    'scoped-checkout.browser.ts',
    'module-first-authoring.spec.ts',
    'universal-project-chat.browser.ts',
  ],
  webServer: {
    command: `node e2e/helpers/start-chat-journey-server.mjs ${port}`,
    cwd: join(import.meta.dirname, '..'),
    url: baseURL,
    timeout: 180_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    env: { DATABASE_URL: process.env.DATABASE_URL, NEXT_TELEMETRY_DISABLED: '1' },
  },
})
