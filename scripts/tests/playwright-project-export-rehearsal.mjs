import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parse } from 'yaml'

const execute = promisify(execFile)
const [archivePath, cachePath, browserPath] = process.argv.slice(2)
assert.ok(archivePath && cachePath && browserPath, 'usage: node rehearse.mjs ZIP NPM_CACHE PLAYWRIGHT_BROWSERS_PATH')
const archive = resolve(archivePath)
const workspace = await mkdtemp(join(tmpdir(), 'portable-playwright-consumer-'))
const project = join(workspace, 'appraise-playwright')
const home = join(workspace, 'home')
await mkdir(home)
await mkdir(join(workspace, '.github', 'workflows'), { recursive: true })
const unrelated = join(workspace, '.github', 'workflows', 'existing.yml')
const priorWorkflow = 'name: Existing workflow\n'
await writeFile(unrelated, priorWorkflow)
await execute('unzip', ['-nq', archive, '-d', workspace])
assert.equal(await readFile(unrelated, 'utf8'), priorWorkflow)
const manifest = JSON.parse(await readFile(join(project, 'appraise-project.json'), 'utf8'))
assert.equal(manifest.engine, 'playwright')
assert.equal(manifest.scenarios.length, 1)
assert.deepEqual(manifest.environmentVariables, ['APPRAISE_BASE_URL'])
assert.deepEqual(manifest.secretNames, [])
const workflow = await readFile(join(workspace, '.github', 'workflows', 'appraise-playwright.yml'), 'utf8')
const document = parse(workflow, { version: '1.2', uniqueKeys: true })
assert.deepEqual(document.on, { push: null, schedule: [{ cron: '17 3 * * *' }], workflow_dispatch: null })
assert.deepEqual(document.permissions, { contents: 'read' })
assert.deepEqual(Object.keys(document.jobs), ['playwright'])
const job = document.jobs.playwright
assert.equal(job['runs-on'], 'ubuntu-latest')
assert.equal(job.defaults.run['working-directory'], 'appraise-playwright')
const [address, checkout, setupNode, install, browsers, test, upload] = job.steps
assert.equal(job.steps.length, 7)
assert.equal(address.if, '${{ !vars.APPRAISE_BASE_URL }}')
assert.deepEqual(checkout, { uses: 'actions/checkout@v7', with: { 'persist-credentials': false } })
assert.deepEqual(setupNode, {
  uses: 'actions/setup-node@v7',
  with: {
    'node-version': '22',
    cache: 'npm',
    'cache-dependency-path': 'appraise-playwright/package-lock.json',
  },
})
assert.deepEqual(install, { run: 'npm ci' })
assert.deepEqual(browsers, { run: 'npx --no-install playwright install --with-deps chromium' })
assert.deepEqual(test, { run: 'npm test', env: { APPRAISE_BASE_URL: '${{ vars.APPRAISE_BASE_URL }}' } })
assert.deepEqual(upload, {
  uses: 'actions/upload-artifact@v7',
  if: 'always()',
  with: {
    name: 'appraise-playwright-results',
    path: 'appraise-playwright/test-results',
  },
})
const env = {
  HOME: home,
  PATH: process.env.PATH,
  PLAYWRIGHT_BROWSERS_PATH: resolve(browserPath),
  CI: '1',
  npm_config_offline: 'true',
  npm_config_cache: resolve(cachePath),
  npm_config_update_notifier: 'false',
}
assert.match(process.version, /^v22\./)
const executeStep = (command, suffix = []) => {
  const [bin, ...args] = command.split(' ')
  return execute(bin, [...args, ...suffix], { cwd: project, env })
}
await executeStep(install.run)
const depsProbe = await executeStep(browsers.run, ['--dry-run']).then(
  () => 'passed',
  error => {
    if (error.code !== 1 || !String(error.stdout).includes("'apt-get install -s' exited with code 100")) throw error
    return 'host apt simulation unavailable (exit 100)'
  },
)
// The disposable job uses pre-provisioned OS libraries and a pinned browser cache.
const browserInstall = browsers.run.replace(' --with-deps', '')
const browserPlan = await executeStep(browserInstall, ['--dry-run'])
assert.match(browserPlan.stdout, /chromium/i)
await executeStep(browserInstall)
const source = await readFile(join(project, manifest.scenarios[0].source), 'utf8')
assert.equal('sha256:' + createHash('sha256').update(source).digest('hex'), manifest.scenarios[0].sourceHash)
const expected = /const expected = ("[^"\r\n]*(?:\\.[^"\r\n]*)*")\n    const actual = await page\.title\(\)/.exec(
  source,
)
assert.ok(expected, 'Expected a frozen literal title in the exported code.')
const correct = JSON.parse(expected[1])
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
let title = correct
let visits = 0
let nonGetRequests = 0
const server = createServer((request, response) => {
  if (request.method !== 'GET') {
    nonGetRequests++
    return void response.writeHead(405).end()
  }
  if (request.url !== '/checkout') return void response.writeHead(404).end()
  visits++
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end('<!doctype html><title>' + escape(title) + '</title>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
env.APPRAISE_BASE_URL = 'http://127.0.0.1:' + server.address().port + '/checkout'
const observations = []
try {
  for (const [label, expectedExit] of [
    ['pass', 0],
    ['wrong-title', 1],
  ]) {
    if (expectedExit) title = 'Deliberately wrong local title'
    const exit = await executeStep(test.run).then(
      () => 0,
      error => {
        if (error.code !== expectedExit) process.stderr.write(error.stdout + '\n' + error.stderr)
        return error.code
      },
    )
    assert.equal(exit, expectedExit)
    const reportBytes = await readFile(join(project, 'test-results', 'report.json'))
    await writeFile(join(workspace, label + '-report.json'), reportBytes)
    const report = JSON.parse(reportBytes)
    assert.deepEqual(
      [report.stats.expected, report.stats.unexpected, report.stats.skipped],
      expectedExit ? [0, 1, 0] : [1, 0, 0],
    )
    const spec = report.suites[0].specs[0].tests[0].results[0]
    const attachment = spec.attachments.find(item => item.name === 'scenario-result')
    assert.ok(attachment?.body)
    const detail = JSON.parse(Buffer.from(attachment.body, 'base64').toString())
    assert.equal(detail.status, expectedExit ? 'FAILED' : 'PASSED')
    assert.equal(detail.planHash, manifest.scenarios[0].planHash)
    assert.equal(detail.steps[0].status, 'PASSED')
    assert.ok(
      detail.steps.some(
        step =>
          step.expected === correct && step.observed === title && step.status === (expectedExit ? 'FAILED' : 'PASSED'),
      ),
    )
    observations.push({
      label,
      exit,
      status: detail.status,
      reportSha256: createHash('sha256').update(reportBytes).digest('hex'),
    })
  }
  assert.equal(visits, 2)
  assert.equal(nonGetRequests, 0)
  assert.equal(await readFile(unrelated, 'utf8'), priorWorkflow)
  console.log(
    JSON.stringify({
      workspace,
      observations,
      visits,
      nonGetRequests,
      appraiseService: false,
      workflowSyntax: 'YAML 1.2 + job contract',
      workflowSha256: createHash('sha256').update(workflow).digest('hex'),
      zipSha256: createHash('sha256')
        .update(await readFile(archive))
        .digest('hex'),
      node: process.version,
      browserInstall: 'pinned cache; system libraries pre-provisioned',
      depsProbe,
    }),
  )
} finally {
  server.close()
}
