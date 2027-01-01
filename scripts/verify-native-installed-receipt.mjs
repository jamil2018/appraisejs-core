// Replay the first saved test's actual download against a receipt that arrives after navigation.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const [engine, archive, database] = process.argv.slice(2)
assert.ok(['PLAYWRIGHT', 'SELENIUM'].includes(engine))
const db = new DatabaseSync(database, { readOnly: true })
const artifacts = db.prepare('SELECT artifactJson FROM EngineNativeArtifact').all()
db.close()
assert.equal(artifacts.length, 1)
const saved = JSON.parse(artifacts[0].artifactJson)
assert.equal(saved.engine, engine.toLowerCase())
const { files, stepMappings } = saved
assert.deepEqual(
  stepMappings.map(step => step.action.id),
  ['browser.navigation.goto', 'browser.assertions.text'],
)
const ids = stepMappings.map(step => step.stepId)
const cwd = await mkdtemp(join(tmpdir(), 'installed-receipt-'))
const baseUrl = 'http://127.0.0.1:43217'
let receipt
let hits = 0
const server = createServer((request, response) => {
  if (request.url === '/receipt') {
    hits++
    // Only the target response is delayed. Neither the test nor the runner sleeps.
    setTimeout(() => response.end(receipt), 850)
  } else if (request.url === '/') {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(
      '<!doctype html><title>Checkout</title><h1></h1><script>fetch("/receipt").then(r=>r.text()).then(v=>document.querySelector("h1").textContent=v)</script>',
    )
  } else response.writeHead(204).end()
})

async function verifySource() {
  for (const file of files) assert.deepEqual(await readFile(join(cwd, file.path)), Buffer.from(file.source))
}

async function checkReport(stdout, expected) {
  if (engine === 'PLAYWRIGHT') {
    const report = JSON.parse(await readFile(join(cwd, 'test-results/report.json'), 'utf8'))
    const [result] = report.suites[0].specs[0].tests[0].results
    assert.equal(result.status, expected)
    assert.deepEqual(
      result.steps.map(step => step.title),
      ids,
    )
    assert.equal(result.steps[0].error, undefined)
    if (expected === 'failed') assert.match(result.steps[1].error.message, /Wrong receipt/)
  } else {
    const [result] = JSON.parse(stdout).cases
    assert.equal(result.outcome, expected)
    assert.deepEqual(
      result.steps.map(step => step.stepId),
      ids,
    )
    assert.deepEqual(
      result.steps.map(step => step.status),
      ['passed', expected],
    )
    if (expected === 'failed') assert.match(result.steps[1].error, /Wrong receipt/)
  }
}

async function replay(value, expected) {
  receipt = value
  hits = 0
  const run = await exec('npm', ['test', '--silent'], {
    cwd,
    timeout: 90000,
    env: { ...process.env, APPRAISE_BASE_URL: baseUrl },
  }).then(
    r => ({ ...r, code: 0 }),
    error => error,
  )
  assert.equal(run.code, expected === 'passed' ? 0 : 1, run.stdout + run.stderr)
  await checkReport(run.stdout, expected)
  assert.equal(hits, 1)
  await verifySource()
  console.log(
    JSON.stringify({ phase: 'saved-receipt-replay', engine, receipt, expected, ids, sourceFiles: files.length }),
  )
}

try {
  const listing = await exec('unzip', ['-Z1', archive])
  assert.deepEqual(listing.stdout.trim().split('\n').sort(), files.map(file => file.path).sort())
  await exec('unzip', ['-q', archive], { cwd })
  await verifySource()
  await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
  await verifySource()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(43217, '127.0.0.1', resolve)
  })
  await replay('Receipt: Native installed checkout confirmed', 'passed')
  await replay('Wrong receipt', 'failed')
} finally {
  server.closeAllConnections()
  if (server.listening) await new Promise(resolve => server.close(resolve))
  await rm(cwd, { recursive: true, force: true })
}
