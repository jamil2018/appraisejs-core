import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { openSync, closeSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { experiment, freePort } from './measure.mjs'

// Only the ordinary retry path: the test returns after checking the recovered report.
// Use a fresh database and disposable scripted-provider app on each replay.
const { dir, env, checkpoint, record, time, sample, finish } = experiment('journeys')
function checkExit(index, path, code) {
  const output = readFileSync(path, 'utf8')
  record({ index, playwrightExit: code, connectionResetLogLines: output.match(/ECONNRESET/g)?.length ?? 0 })
  if (code !== 0) console.error(output.slice(-2400))
  assert.equal(code, 0)
}

async function replay(index) {
  const dbPath = join(dir, 'journey-' + index + '.db')
  const path = join(dir, 'playwright-' + index + '.log')
  const log = openSync(path, 'w')
  const child = spawn(
    process.execPath,
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      '-c',
      'e2e/chat-journey.playwright.config.ts',
      'scoped-checkout.browser.ts',
      '--reporter=list',
      '--output',
      join(dir, 'pw-' + index),
    ],
    {
      stdio: ['ignore', log, log],
      detached: true,
      env: {
        ...env,
        E2E_PORT: String(await freePort()),
        APPRAISE_E2E_CHAT_JOURNEY_DB: dbPath,
        APPRAISE_E2E_ORDER_MISMATCH: '1',
        APPRAISE_E2E_RETRY: '1',
      },
    },
  )
  closeSync(log)
  let pressure
  const guard = setInterval(() => {
    try {
      sample('replay-' + index)
    } catch (err) {
      clearInterval(guard)
      pressure = err
      process.kill(-child.pid, 'SIGTERM')
    }
  }, 2000)
  try {
    const [code] = await once(child, 'exit')
    if (pressure) throw pressure
    checkExit(index, path, code)
  } finally {
    clearInterval(guard)
  }
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const runs = db
      .prepare(
        `SELECT r.id,r.status,r.result,r.evidenceHealth,r.completedAt-r.startedAt AS durationMs,
      e.receiptHash,p.id AS reportId FROM TestRun r LEFT JOIN QualityJourneyExecutionEvidenceReceipt e ON r.id=e.testRunId
      LEFT JOIN Report p ON p.testRunId=r.id ORDER BY r.startedAt`,
      )
      .all()
    const attempts = db
      .prepare('SELECT count(*) AS n FROM QualityJourneyWorkAttempt WHERE dispatchAdapterId IS NOT NULL')
      .get().n
    const journey = db.prepare('SELECT id,stage,status FROM QualityJourney').get()
    record({ index, journey, runs, attempts })
    assert.equal(journey.status, 'CLOSED')
    assert.ok(attempts > 0)
    assert.deepEqual(
      runs.map(r => r.result),
      ['FAILED', 'PASSED'],
    )
    assert.ok(runs.every(r => r.status === 'COMPLETED' && r.evidenceHealth === 'valid' && r.receiptHash && r.reportId))
  } finally {
    db.close()
  }
}
let pass = false
try {
  checkpoint('start')
  const count = process.argv.includes('--pilot') ? 1 : 3
  for (let i = 1; i <= count; i++) {
    await time('scripted', 'freshDevReplay', () => replay(i))
    checkpoint('complete-' + i)
  }
  pass = true
} finally {
  finish(pass)
}
