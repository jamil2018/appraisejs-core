import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const args = process.argv.slice(2)
const pilot = 'chat-first-checkout-pilot.spec.ts'
const pilotConfig = '--config=e2e/chat-journey.playwright.config.ts'

function run(options, env = process.env) {
  const result = spawnSync(process.execPath, [cli, 'test', ...options], { stdio: 'inherit', env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = result.status ?? 1
}

if (args.length && args.join(' ') !== '--list') {
  // Preserve Playwright's own file, grep and configuration handling for focused runs.
  run(args)
} else {
  // Ordinary fixtures reset shared records that completed Journey evidence must retain.
  const scratch = mkdtempSync(join(tmpdir(), 'appraise-playwright-'))
  try {
    const journeys = 'quality-journey-.*\\.spec\\.ts'
    const suites = [
      ['app', '--grep-invert', journeys + '|(first-test|chat-first-checkout-pilot)\\.spec\\.ts'],
      // The first-test flow starts from an app that has no projects yet.
      ['first-test', 'first-test.spec.ts'],
      ['journeys', journeys],
    ]
    // The scaffold omits the checkout pilot and its disposable provider.
    if (existsSync(join('e2e', pilot))) suites.push(['pilot', pilotConfig, pilot])
    for (const [name, ...options] of suites) {
      const database = join(scratch, name + '.db')
      const env = {
        ...process.env,
        DATABASE_URL: 'file:' + database,
        APPRAISE_E2E_CHAT_JOURNEY_DB: database,
        APPRAISE_E2E_ISOLATED: '1',
      }
      delete env.PLAYWRIGHT_BASE_URL
      run([...options, '--output=test-results/' + name, ...args], env)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
