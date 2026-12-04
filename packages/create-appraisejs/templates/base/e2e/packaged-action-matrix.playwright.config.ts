import { defineConfig } from '@playwright/test'

const app = process.env.APPRAISE_PACKAGED_APP
const database = process.env.DATABASE_URL
const port = Number(process.env.E2E_PORT ?? 3493)
const layout = process.env.APPRAISE_MATRIX_LAYOUT
if (!app || !database?.startsWith('file:/')) {
  throw new Error('Supply APPRAISE_PACKAGED_APP and a migrated disposable SQLite DATABASE_URL.')
}
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Supply an unused local E2E_PORT.')
const baseURL = `http://127.0.0.1:${port}`
process.env.PLAYWRIGHT_BASE_URL = baseURL

export default defineConfig({
  testDir: '.',
  testMatch:
    layout === 'narrow' || layout === 'zoom'
      ? 'packaged-reflow.spec.ts'
      : layout === 'stages'
        ? 'project-chat-journey-start.browser.ts'
        : ['module-first-authoring.spec.ts', 'runs-and-reports.spec.ts', 'universal-project-chat.browser.ts'],
  grep: layout === 'stages' ? /Journey stage previews/ : undefined,
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 10_000 },
  outputDir: process.env.APPRAISE_PACKAGED_RESULTS ?? '../.appraisejs/packaged-action-matrix',
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: {
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX === '1' ? false : undefined,
    },
  },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -H 127.0.0.1 -p ${port}`,
    cwd: app,
    url: baseURL,
    timeout: 90_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    env: { NEXT_TELEMETRY_DISABLED: '1', ENVIRONMENT: 'local', APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED: 'false' },
  },
})
