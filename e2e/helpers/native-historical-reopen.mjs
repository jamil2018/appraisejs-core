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
const read = () => {
  const runs = db.prepare('SELECT id, runId, name, targetProjectId, status, result, intent, evidenceHealth FROM TestRun').all()
  assert.equal(runs.length, 1)
  const run = runs[0]
  assert.equal(run.status, 'COMPLETED')
  assert.equal(run.result, 'PASSED')
  assert.equal(run.intent, 'INDEPENDENT')
  const reports = db.prepare('SELECT id, name FROM Report WHERE testRunId=?').all(run.id)
  assert.equal(reports.length, 1)
  const report = reports[0]
  const steps = db.prepare('SELECT s.id,s.name,s.status,s.duration FROM ReportStep s JOIN ReportScenario sc ON s.reportScenarioId=sc.id JOIN ReportFeature f ON sc.reportFeatureId=f.id WHERE f.reportId=? ORDER BY s.id').all(report.id)
  assert.ok(steps.length >= 2)
  assert.ok(steps.some(step => step.name.includes(marker)), JSON.stringify(steps))
  return { run, report, steps }
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
const context = await browser.newContext()
let fixture
try {
  const page = await context.newPage()
  await context.route('**/*', route => new URL(route.request().url()).origin === app ? route.continue() : route.abort())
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
    try { await page.getByRole('heading', { name: 'Run passed' }).waitFor({ timeout: 120000 }) }
    catch (error) { console.error('Legacy fixture status', (await page.locator('main').innerText()).slice(0, 3000)); throw error }
  }
  const snapshot = read()
  const path = '?project=' + snapshot.run.targetProjectId
  await page.goto(app + '/test-runs/' + snapshot.run.id + path)
  await page.getByRole('heading', { name: 'Test Run Details' }).waitFor({ timeout: 60000 })
  await page.getByRole('link', { name: /View Report/i }).waitFor()
  await page.goto(app + '/reports/' + snapshot.report.id + path)
  await page.getByRole('heading', { name: /Test Run Report:/ }).waitFor({ timeout: 60000 })
  await page.getByText(marker, { exact: false }).first().waitFor()
  const response = await context.request.get(app + '/api/test-runs/' + snapshot.run.runId + '/download?targetProjectId=' + snapshot.run.targetProjectId)
  assert.equal(response.status(), 200)
  assert.match(response.headers()['content-type'], /zip/)
  const archive = checkpoint + '.' + phase + '.zip'
  await writeFile(archive, await response.body())
  const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n').sort()
  assert.ok(entries.includes('cucumber.json'), JSON.stringify(entries))
  const files = entries.filter(name => !name.endsWith('/')).map(name => ({ name, sha256: sha(execFileSync('unzip', ['-p', archive, name], { maxBuffer: 128 * 1024 * 1024 })) }))
  const raw = JSON.parse(execFileSync('unzip', ['-p', archive, 'cucumber.json'], { encoding: 'utf8' }))
  assert.ok(Array.isArray(raw) && raw.length > 0)
  assert.ok(JSON.stringify(raw).includes(marker))
  // node:sqlite rows have null prototypes; compare their serialized values, not JavaScript object prototypes.
  const exact = JSON.parse(JSON.stringify({ ...snapshot, files }))
  if (phase === 'legacy') await writeFile(checkpoint, JSON.stringify(exact))
  else assert.deepEqual(exact, JSON.parse(await readFile(checkpoint, 'utf8')))
  console.log(JSON.stringify({ phase, evidenceEntries: files.map(file => file.name), steps: snapshot.steps.length, result: snapshot.run.result }))
} finally {
  await browser.close()
  db.close()
  if (fixture) await new Promise(resolve => fixture.close(resolve))
}
