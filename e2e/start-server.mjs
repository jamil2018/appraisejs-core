import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const port = process.argv[2] ?? '3200'
const databaseUrl = process.env.DATABASE_URL ?? 'file:./e2e.db'

function sqlitePathFromDatabaseUrl(value) {
  if (!value.startsWith('file:')) {
    return null
  }

  const sqlitePath = value.replace(/^file:/, '')
  return isAbsolute(sqlitePath) ? sqlitePath : resolve(process.cwd(), 'prisma', sqlitePath)
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    stdio: 'inherit',
    shell: false,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
    },
  })

  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

const sqlitePath = sqlitePathFromDatabaseUrl(databaseUrl)
if (sqlitePath) {
  rmSync(sqlitePath, { force: true })
  rmSync(`${sqlitePath}-journal`, { force: true })
}

run(process.execPath, ['e2e/apply-migrations.mjs'])

const fixtureCodexHome = mkdtempSync(join(tmpdir(), 'appraise-e2e-codex-'))
process.once('exit', () => rmSync(fixtureCodexHome, { recursive: true, force: true }))

const server = spawn('npx', ['next', 'start', '-H', '127.0.0.1', '-p', port], {
  cwd: process.cwd(),
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    CODEX_HOME: fixtureCodexHome,
    APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED: 'false',
    DATABASE_URL: databaseUrl,
    ENVIRONMENT: 'local',
    NEXT_TELEMETRY_DISABLED: '1',
    // Holds a stand-in for VS Code, so tests of "Open in VS Code" don't need it installed and open no windows.
    PATH: `${resolve('e2e/fixtures/editors')}${delimiter}${process.env.PATH}`,
  },
})

server.on('exit', code => {
  process.exit(code ?? 0)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.kill(signal)
  })
}
