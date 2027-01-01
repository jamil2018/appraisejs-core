// This qualification uses an actual legacy release run, then reopens it from
// the candidate in the same workspace, without building the old executable.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { writeFile, readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const [phase, port, database, checkpoint] = process.argv.slice(2)
assert.ok(['legacy', 'reopen'].includes(phase))
const { chromium } = createRequire(join(process.cwd(), 'package.json'))('playwright')
const app = 'http://127.0.0.1:' + Number(port)
const marker = 'Native upgrade historical evidence'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const db = new DatabaseSync(database, { readOnly: true })
// The installed app can hold a short SQLite write transaction while persisting native evidence.
// This read-only observer waits for that lock; it does not retry application operations or waive assertions.
db.exec('PRAGMA busy_timeout = 5000')
const read = () => {
  const runs = db
    .prepare('SELECT id, runId, name, targetProjectId, status, result, intent, evidenceHealth FROM TestRun')
    .all()
  assert.equal(runs.length, 1)
  const run = runs[0]
  assert.equal(run.status, 'COMPLETED')
  assert.equal(run.result, 'PASSED')
  assert.equal(run.intent, 'INDEPENDENT')
  const reports = db.prepare('SELECT id, name FROM Report WHERE testRunId=?').all(run.id)
  assert.equal(reports.length, 1)
  const report = reports[0]
  const steps = db
    .prepare(
      'SELECT s.id,s.name,s.status,s.duration FROM ReportStep s JOIN ReportScenario sc ON s.reportScenarioId=sc.id JOIN ReportFeature f ON sc.reportFeatureId=f.id WHERE f.reportId=? ORDER BY s.id',
    )
    .all(report.id)
  assert.ok(steps.length >= 2)
  assert.ok(
    steps.some(step => step.name.includes(marker)),
    JSON.stringify(steps),
  )
  return { run, report, steps }
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
const context = await browser.newContext()
let fixture
try {
  const page = await context.newPage()
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === app ? route.continue() : route.abort(),
  )
  if (phase === 'legacy') {
    fixture = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><title>Upgrade fixture</title><h1>' + marker + '</h1>')
    })
    await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve))
    await page.goto(app + '/projects')
    await page.getByText('Or test one page without AI').click()
    await page.getByRole('textbox', { name: 'Web address' }).fill('127.0.0.1:' + fixture.address().port)
    await page.getByRole('button', { name: 'Create and run test' }).click()
    try {
      await page.getByRole('heading', { name: 'Run passed' }).waitFor({ timeout: 120000 })
    } catch (error) {
      console.error('Legacy fixture status', (await page.locator('main').innerText()).slice(0, 3000))
      throw error
    }
  }
  const snapshot = read()
  const path = '?project=' + snapshot.run.targetProjectId
  await page.goto(app + '/test-runs/' + snapshot.run.id + path)
  await page.getByRole('heading', { name: 'Test Run Details' }).waitFor({ timeout: 60000 })
  await page.getByRole('link', { name: /View Report/i }).waitFor()
  await page.goto(app + '/reports/' + snapshot.report.id + path)
  await page.getByRole('heading', { name: /Test Run Report:/ }).waitFor({ timeout: 60000 })
  await page.getByText(marker, { exact: false }).first().waitFor()
  const response = await context.request.get(
    app + '/api/test-runs/' + snapshot.run.runId + '/download?targetProjectId=' + snapshot.run.targetProjectId,
  )
  assert.equal(response.status(), 200)
  assert.match(response.headers()['content-type'], /zip/)
  const archive = checkpoint + '.' + phase + '.zip'
  await writeFile(archive, await response.body())
  const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n').sort()
  assert.ok(entries.includes('cucumber.json'), JSON.stringify(entries))
  const files = entries
    .filter(name => !name.endsWith('/'))
    .map(name => ({
      name,
      sha256: sha(execFileSync('unzip', ['-p', archive, name], { maxBuffer: 128 * 1024 * 1024 })),
    }))
  const raw = JSON.parse(execFileSync('unzip', ['-p', archive, 'cucumber.json'], { encoding: 'utf8' }))
  assert.ok(Array.isArray(raw) && raw.length > 0)
  assert.ok(JSON.stringify(raw).includes(marker))
  // node:sqlite rows have null prototypes; compare their serialized values, not JavaScript object prototypes.
  const exact = JSON.parse(JSON.stringify({ ...snapshot, files }))
  if (phase === 'legacy') await writeFile(checkpoint, JSON.stringify(exact))
  else assert.deepEqual(exact, JSON.parse(await readFile(checkpoint, 'utf8')))
  console.log(
    JSON.stringify({
      phase,
      evidenceEntries: files.map(file => file.name),
      steps: snapshot.steps.length,
      result: snapshot.run.result,
    }),
  )
  if (phase === 'reopen' && process.env.APPRAISE_E2E_NATIVE_CONTINUATION === '1') {
    const project = db
      .prepare('SELECT automationFramework FROM TargetProject WHERE id=?')
      .get(snapshot.run.targetProjectId)
    assert.equal(project.automationFramework, 'PLAYWRIGHT', 'Do not silently change the historical project engine.')
    const environment = db
      .prepare('SELECT id,name,baseUrl FROM Environment WHERE targetProjectId=?')
      .get(snapshot.run.targetProjectId)
    const suite = db.prepare('SELECT id,name FROM TestSuite WHERE targetProjectId=?').get(snapshot.run.targetProjectId)
    const target = new URL(environment.baseUrl)
    assert.equal(target.hostname, '127.0.0.1')
    fixture = createServer((req, res) =>
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<!doctype html><title>Upgrade fixture</title><h1>' + marker + '</h1>'),
    )
    await new Promise(resolve => fixture.listen(Number(target.port), '127.0.0.1', resolve))
    await page.goto(app + '/test-runs/create' + path)
    await page.getByLabel('Name', { exact: true }).fill('Native continuation of saved historical suite')
    await page.getByRole('radio', { name: 'By Test Suites' }).click()
    await page.getByRole('button', { name: 'Select test suite(s)' }).click()
    const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
    await dialog.getByRole('checkbox', { name: 'Select suite ' + suite.name, exact: true }).check()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByLabel('Environment', { exact: true }).click()
    await page.getByRole('option', { name: environment.name, exact: true }).click()
    await page.getByRole('button', { name: 'Review native source', exact: true }).click()
    const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
    await start.waitFor({ timeout: 60000 })
    assert.equal(db.prepare('SELECT count(*) AS n FROM TestRun').get().n, 1, 'Source review must not execute.')
    const artifact = db
      .prepare('SELECT artifactHash,artifactJson FROM EngineNativeArtifact WHERE targetProjectId=?')
      .get(snapshot.run.targetProjectId)
    assert.ok(artifact)
    await start.click()
    await page.waitForURL(/\/test-runs\/(?!create)[^/]+/)
    const deadline = Date.now() + 180000
    let successor
    do {
      successor = db.prepare('SELECT id,runId,status,result FROM TestRun WHERE id<>?').get(snapshot.run.id)
      if (successor?.status === 'COMPLETED') break
      await new Promise(r => setTimeout(r, 200))
    } while (Date.now() < deadline)
    assert.equal(
      successor?.result,
      'PASSED',
      JSON.stringify(db.prepare('SELECT status,errorMessage FROM EngineNativeQualificationReceipt').all()),
    )
    assert.equal(db.prepare('SELECT count(*) AS n FROM TestRun').get().n, 2)
    assert.equal(db.prepare('SELECT count(*) AS n FROM RuntimeCapsule WHERE testRunId=?').get(successor.id).n, 0)
    const receipt = db
      .prepare(
        'SELECT engine,artifactHash,policyScope,reportText FROM EngineNativeQualificationReceipt WHERE testRunId=?',
      )
      .get(successor.id)
    assert.equal(receipt.engine, 'playwright')
    assert.equal(receipt.policyScope, 'portable-independent-reviewed-target-v1')
    assert.equal(receipt.artifactHash, artifact.artifactHash)
    const nativeZip = checkpoint + '.continued-native.zip'
    await writeFile(
      nativeZip,
      await (
        await context.request.get(
          app +
            '/api/test-runs/' +
            successor.runId +
            '/download?targetProjectId=' +
            snapshot.run.targetProjectId +
            '&artifact=native-source',
        )
      ).body(),
    )
    for (const file of JSON.parse(artifact.artifactJson).files)
      assert.deepEqual(execFileSync('unzip', ['-p', nativeZip, file.path]), Buffer.from(file.source))
    await page.goto(app + '/reports/' + snapshot.report.id + path)
    await page.getByText(marker, { exact: false }).first().waitFor()
    const oldAgain = checkpoint + '.old-after-native.zip'
    const oldResponse = await context.request.get(
      app + '/api/test-runs/' + snapshot.run.runId + '/download?targetProjectId=' + snapshot.run.targetProjectId,
    )
    assert.equal(oldResponse.status(), 200)
    await writeFile(oldAgain, await oldResponse.body())
    for (const file of files) assert.equal(sha(execFileSync('unzip', ['-p', oldAgain, file.name])), file.sha256)
    console.log(
      JSON.stringify({
        phase: 'existing-legacy-suite-continued',
        engine: receipt.engine,
        artifactHash: receipt.artifactHash,
        oldEvidenceUnchanged: true,
        result: successor.result,
      }),
    )
  }
} finally {
  await browser.close()
  db.close()
  if (fixture) await new Promise(resolve => fixture.close(resolve))
}
