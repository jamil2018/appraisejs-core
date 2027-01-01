import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const [port, dbPath, engine, archive] = process.argv.slice(2)
assert.ok(['PLAYWRIGHT', 'SELENIUM'].includes(engine))
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('playwright')
const app = 'http://127.0.0.1:' + Number(port)
const server = createServer((req, res) =>
  res
    .writeHead(200, { 'content-type': 'text/html' })
    .end('<!doctype html><title>Native installed checkout</title><h1>Native installed checkout</h1>'),
)
await new Promise(resolve => server.listen(43217, '127.0.0.1', resolve))
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
const db = new DatabaseSync(dbPath, { readOnly: true })
// The app persists a real run and its evidence in short SQLite write transactions.
// The observation connection is read-only and waits at most five seconds per lock;
// no application action, assertion, or run is retried.
db.exec('PRAGMA busy_timeout = 5000')
try {
  const context = await browser.newContext()
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === app ? route.continue() : route.abort(),
  )
  const page = await context.newPage()
  await page.goto(app + '/projects')
  await page.getByText('Or test one page without AI').click()
  await page.getByLabel('Automation engine', { exact: true }).selectOption(engine)
  await page.getByRole('textbox', { name: 'Web address' }).fill('127.0.0.1:43217')
  await page.getByRole('button', { name: 'Create and review test', exact: true }).click()
  await page.waitForURL(/\/test-cases\/(?!create)[^/?]+/, { timeout: 120000 })
  assert.equal(db.prepare('SELECT count(*) n FROM TestRun').get().n, 0)
  const project = db.prepare('SELECT id,automationFramework FROM TargetProject').get()
  assert.equal(project.automationFramework, engine)
  await page.getByRole('button', { name: 'Prepare native source', exact: true }).click()
  await page.getByText(new RegExp(engine.toLowerCase() + ' · sha256:')).waitFor({ timeout: 60000 })
  const before = db
    .prepare('SELECT artifactHash,artifactJson FROM EngineNativeArtifact WHERE targetProjectId=?')
    .get(project.id)
  assert.ok(before)
  assert.equal(db.prepare('SELECT count(*) n FROM TestRun').get().n, 0)
  await page.getByRole('link', { name: 'Start a reviewed run', exact: true }).click()
  await page.waitForURL(/\/test-runs\/create/)
  await page.getByLabel('Name', { exact: true }).fill('Native installed first check')
  await page.getByRole('radio', { name: 'By Test Suites' }).click()
  await page.getByRole('button', { name: 'Select test suite(s)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
  await dialog.getByRole('checkbox', { name: 'Select suite First tests', exact: true }).check()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByLabel('Environment', { exact: true }).click()
  await page.getByRole('option', { name: 'Local', exact: true }).click()
  await page.getByRole('button', { name: 'Review native source', exact: true }).click()
  await page.getByText(/Reviewed target:.*127\.0\.0\.1:43217/).waitFor()
  await page.getByRole('button', { name: 'Start reviewed native run', exact: true }).click()
  await page.waitForURL(/\/test-runs\/(?!create)[^/]+/)
  const deadline = Date.now() + 180000
  let result
  do {
    result = db.prepare('SELECT status,result FROM TestRun WHERE targetProjectId=?').get(project.id)
    if (result?.status === 'COMPLETED') break
    await new Promise(resolve => setTimeout(resolve, 200))
  } while (Date.now() < deadline)
  assert.equal(
    result?.result,
    'PASSED',
    JSON.stringify(db.prepare('SELECT status,errorMessage FROM EngineNativeQualificationReceipt').all()),
  )
  const run = db.prepare('SELECT id,runId,status,result FROM TestRun WHERE targetProjectId=?').get(project.id)
  assert.equal(run.status, 'COMPLETED')
  assert.equal(run.result, 'PASSED')
  const receipt = db
    .prepare(
      'SELECT artifactHash,engine,reportText,policyScope FROM EngineNativeQualificationReceipt WHERE testRunId=?',
    )
    .get(run.id)
  assert.equal(receipt.engine, engine.toLowerCase())
  assert.equal(receipt.policyScope, 'portable-independent-reviewed-target-v1')
  assert.equal(receipt.artifactHash, before.artifactHash)
  assert.equal(db.prepare('SELECT count(*) n FROM RuntimeCapsule WHERE testRunId=?').get(run.id).n, 0)
  const report = db.prepare('SELECT id FROM Report WHERE testRunId=?').get(run.id)
  await page.goto(app + '/reports/' + report.id + '?project=' + project.id)
  await page.getByText('/ shows “Native installed checkout”', { exact: true }).waitFor()
  const exportResponse = await context.request.get(
    app + '/api/test-runs/' + run.runId + '/download?targetProjectId=' + project.id + '&artifact=native-source',
  )
  assert.equal(exportResponse.status(), 200)
  await writeFile(archive, await exportResponse.body())
  for (const file of JSON.parse(before.artifactJson).files)
    assert.deepEqual(execFileSync('unzip', ['-p', archive, file.path]), Buffer.from(file.source))
  const raw = await context.request.get(app + '/api/test-runs/' + run.runId + '/download?targetProjectId=' + project.id)
  assert.equal(raw.status(), 200)
  await writeFile(archive + '.raw.zip', await raw.body())
  assert.equal(
    execFileSync('unzip', ['-p', archive + '.raw.zip', engine.toLowerCase() + '-native-report.json'], {
      encoding: 'utf8',
    }),
    receipt.reportText,
  )
  console.log(
    JSON.stringify({
      phase: 'installed-native',
      engine,
      result: run.result,
      sourceFiles: JSON.parse(before.artifactJson).files.length,
    }),
  )
} finally {
  db.close()
  await browser.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
