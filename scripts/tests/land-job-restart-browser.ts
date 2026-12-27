import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function restartableLandServer(app: string, home: string, rawPid: string | undefined) {
  const url = new URL(app)
  const originalPid = Number(rawPid)
  assert.ok(url.hostname === '127.0.0.1' && Number.isSafeInteger(originalPid) && originalPid > 1)
  const core = process.cwd()
  let current: ChildProcess | null = null
  async function stop() {
    if (current) {
      const child = current
      current = null
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill('SIGKILL')
        await exited
      }
    }
  }
  async function restart() {
    if (current) await stop()
    else process.kill(originalPid, 'SIGKILL')
    for (let i = 0; i < 100; i++) {
      const stillRunning = await fetch(url.origin + '/projects', { signal: AbortSignal.timeout(400) }).then(
        () => true,
        () => false,
      )
      if (!stillRunning) break
      await delay(20)
    }
    current = spawn(
      process.execPath,
      [join(core, 'node_modules/next/dist/bin/next'), 'start', core, '-H', '127.0.0.1', '-p', url.port],
      {
        cwd: home,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          NODE_ENV: 'production',
          PATH: process.env.PATH,
          HOME: home,
          DATABASE_URL: process.env.DATABASE_URL,
          NEXT_TELEMETRY_DISABLED: '1',
          ENVIRONMENT: 'local',
          APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED: 'false',
          APPRAISE_GITHUB_CLI_ENABLED: '1',
          APPRAISE_GITHUB_CLI_PATH: join(home, 'gh'),
          APPRAISE_GITHUB_BRANCH_WRITE_ENABLED: process.env.APPRAISE_GITHUB_BRANCH_WRITE_ENABLED,
          APPRAISE_CI_GITHUB_ENABLED: '0',
          APPRAISE_GITHUB_CLI_SETUP_WRITE_ENABLED: '0',
          APPRAISE_BRANCH_FIXTURE_WRITES: '0',
          GIT_ALLOW_PROTOCOL: 'file',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
    )
    current.stdout?.resume()
    current.stderr?.resume()
    for (let i = 0; i < 120; i++) {
      if (current.exitCode !== null || current.signalCode !== null) throw new Error('Restarted Next server exited.')
      const ready = await fetch(url.origin + '/projects', { signal: AbortSignal.timeout(400) }).then(
        response => response.ok,
        () => false,
      )
      if (ready) return
      await delay(100)
    }
    throw new Error('Restarted Next server did not become ready.')
  }
  return { restart, stop }
}

export function readFixtureDispatch(home: string, scope: string, attempt: string) {
  assert.match(scope, /^[0-9a-f]{64}$/)
  assert.match(attempt, /^[a-f0-9-]{36}$/i)
  type Database = {
    prepare(sql: string): { get(scope: string, attempt: string): { state: string; dispatched: number } | undefined }
    close(): void
  }
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
    DatabaseSync: new (path: string, options: { readOnly: boolean }) => Database
  }
  const db = new DatabaseSync(join(home, '.appraise', 'land-proposal-jobs', 'v1.sqlite'), { readOnly: true })
  try {
    const row = db
      .prepare('SELECT state, dispatched FROM proposal_jobs_v1 WHERE scope = ? AND attempt = ?')
      .get(scope, attempt)
    return row ? { state: row.state, dispatched: row.dispatched } : undefined
  } finally {
    db.close()
  }
}
