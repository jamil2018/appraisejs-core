import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const args = process.argv.slice(2)
const pilot = 'chat-first-checkout-pilot.spec.ts'
const specs = names => `(^| )(${names})\\.spec\\.ts`
const forms = 'navigation|authoring|crud-tests|crud-configuration'
const chats = 'conversations'
const journeys = 'quality-journey-[^ ]*'

// Ordinary fixtures reset shared records that completed Journey evidence must retain,
// so every group has its own server and database.
const groups = {
  // Every spec that no other group names, so a new spec file always runs.
  app: ['--grep-invert', specs(`${forms}|${chats}|${journeys}|first-test|custom-action|chat-first-checkout-pilot`)],
  forms: ['--grep', specs(forms)],
  chats: ['--grep', specs(chats)],
  // The first-test flow starts from an app that has no projects yet.
  'first-test': ['--grep', specs('first-test')],
  // A finished run keeps its records, which the shared reset can't remove.
  'custom-action': ['--grep', specs('custom-action')],
  journeys: ['--grep', specs(journeys)],
  pilot: ['--config=e2e/chat-journey.playwright.config.ts', pilot],
}
// Release CI runs three machines. Lanes run side by side, and the groups in a lane run in turn.
// The pilot is one long test that cannot be split, so it gets a machine to itself. It serves
// the app in development mode and is the only group that needs no production build.
const machines = {
  '1/3': [['pilot']],
  '2/3': [['journeys'], ['forms']],
  '3/3': [['app'], ['chats', 'first-test', 'custom-action']],
}
const basePort = Number(process.env.E2E_PORT ?? 3200)

function run(options, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'test', ...options], { stdio: 'inherit', env })
    child.once('error', reject)
    child.once('exit', code => {
      if (code !== 0) process.exitCode = code ?? 1
      resolve()
    })
  })
}

async function runLane(names, port, scratch, extra) {
  for (const name of names) {
    // The scaffold omits the checkout pilot and its disposable provider.
    if (name === 'pilot' && !existsSync(join('e2e', pilot))) continue
    const database = join(scratch, name + '.db')
    const env = {
      ...process.env,
      DATABASE_URL: 'file:' + database,
      APPRAISE_E2E_CHAT_JOURNEY_DB: database,
      APPRAISE_E2E_ISOLATED: '1',
      E2E_PORT: String(port),
      // Playwright writes its compile cache in place, so a lane could read a file another lane is still writing.
      PWTEST_CACHE_DIR: join(scratch, name + '-cache'),
    }
    delete env.PLAYWRIGHT_BASE_URL
    await run([...groups[name], '--output=test-results/' + name, ...extra], env)
  }
}

const machine = args.find(arg => arg.startsWith('--machine='))?.slice('--machine='.length)
const rest = args.filter(arg => !arg.startsWith('--machine='))
if (machine !== undefined && !Object.hasOwn(machines, machine))
  throw new Error(`Unknown machine ${machine}. Use ${Object.keys(machines).join(' or ')}.`)

if (rest.length && rest.join(' ') !== '--list') {
  if (machine) throw new Error('--machine runs whole groups and accepts only --list beside it.')
  // Preserve Playwright's own file, grep and configuration handling for focused runs.
  await run(rest)
} else {
  const scratch = mkdtempSync(join(tmpdir(), 'appraise-playwright-'))
  try {
    const lanes = machine ? machines[machine] : [Object.keys(groups)]
    await Promise.all(lanes.map((names, index) => runLane(names, basePort + index, scratch, rest)))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
