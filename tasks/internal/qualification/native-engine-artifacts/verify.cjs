// Bounded disposable proof, not Appraise production execution or an approval gate.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const exec = promisify(execFile)
const fullRun = process.argv.includes('--run')
const digest = data => createHash('sha256').update(data).digest('hex')
const engineFiles = {
  playwright: ['actions.cjs', 'checkout.spec.cjs', 'playwright.config.cjs', 'package.json', 'package-lock.json'],
  selenium: ['actions.cjs', 'checkout.test.cjs', 'package.json', 'package-lock.json'],
}
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

async function fileManifest(directory, names) {
  return Promise.all([...names].sort().map(async name => [name, digest(await fs.readFile(path.join(directory, name)))]))
}

async function copyReviewedTree(from, to, names) {
  await fs.mkdir(to, { recursive: true })
  for (const name of names) await fs.copyFile(path.join(from, name), path.join(to, name))
}

async function install(directory) {
  await exec(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: directory, timeout: 120000 })
}

async function cli(engine, directory, args, config) {
  const entry = engine === 'playwright'
    ? path.join(directory, 'node_modules', '@playwright', 'test', 'cli.js')
    : 'checkout.test.cjs'
  const argv = engine === 'playwright' ? [entry, 'test', ...args] : ['--test', ...args, entry]
  try {
    const { stdout, stderr } = await exec(process.execPath, argv, {
      cwd: directory, env: { ...process.env, ...config }, timeout: 90000, maxBuffer: 4 * 1024 * 1024,
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

async function discover(engine, directory) {
  const args = engine === 'playwright' ? ['--list', '--reporter=list'] : ['--test-name-pattern=^NO_MATCHING_TEST$']
  const result = await cli(engine, directory, args, {})
  assert.equal(result.code, 0, result.stderr + result.stdout)
  if (engine === 'playwright') assert.match(result.stdout, /shipping-50: Free shipping from \$50/)
  else assert.match(result.stdout, /checkout\.test\.cjs/)
}

async function observedRun(engine, directory, url, shouldPass) {
  const result = await cli(engine, directory, [], { APPRAISE_BASE_URL: url })
  assert.equal(result.code, shouldPass ? 0 : 1, result.stderr + result.stdout)
  if (engine === 'playwright') {
    const report = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'))
    const spec = report.suites.flatMap(s => s.specs)[0]
    assert.match(spec.title, /shipping-50/)
    const testResult = spec.tests[0].results[0]
    assert.equal(testResult.status, shouldPass ? 'passed' : 'failed')
    if (!shouldPass) {
      const failure = JSON.stringify(testResult.errors)
      assert.match(failure, /Free/)
      assert.match(failure, /\$10/)
    }
  } else {
    assert.match(result.stdout, /check-shipping/)
    if (!shouldPass) {
      assert.match(result.stdout, /Free/)
      assert.match(result.stdout, /\$10/)
    }
  }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-engine-proof-'))
  const server = createServer((req, res) => {
    if (!req.url.startsWith('/checkout')) { res.writeHead(404).end(); return }
    const shipping = 'Free'
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><title>Checkout</title><p>Subtotal $50</p><div data-testid="shipping">' + shipping + '</div>',
    )
  })
  const badServer = createServer((req, res) => {
    if (!req.url.startsWith('/checkout')) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><title>Checkout</title><p>Subtotal $50</p><div data-testid="shipping">$10</div>',
    )
  })
  let badHost
  try {
    await Promise.all([server, badServer].map(s => new Promise(resolve => s.listen(0, '127.0.0.1', resolve))))
    badHost = '127.0.0.1:' + badServer.address().port
    const goodURL = 'http://127.0.0.1:' + server.address().port
    const badURL = 'http://' + badHost
    if (fullRun && (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)) {
      throw new Error('Full browser proof requires CHROME_BIN and CHROMEDRIVER_PATH to identify a compatible local browser and driver. No automatic download.')
    }
    const evidence = []
    for (const [engine, names] of Object.entries(engineFiles)) {
      const reviewed = path.join(__dirname, engine)
      const managed = path.join(root, engine, 'managed')
      const exported = path.join(root, engine, 'exported')
      const manifest = await fileManifest(reviewed, names)
      await copyReviewedTree(reviewed, managed, names)
      await copyReviewedTree(reviewed, exported, names)
      assert.deepEqual(await fileManifest(managed, names), manifest)
      assert.deepEqual(await fileManifest(exported, names), manifest)
      for (const destination of [managed, exported]) {
        await install(destination)
        await discover(engine, destination)
        if (fullRun) {
          await observedRun(engine, destination, goodURL, true)
          await observedRun(engine, destination, badURL, false)
        }
        assert.deepEqual(await fileManifest(destination, names), manifest)
      }
      evidence.push({ engine, digest: digest(JSON.stringify(manifest)), files: manifest.length,
        managedAndExportedSourceEqual: true, nativeRunnerDiscovery: engine === 'playwright' ? 'test listed' : 'test file loaded without browser execution',
        browserPassAndFailureOnBothCopies: fullRun ? 'verified' : 'not run' })
    }
    console.log(JSON.stringify({ scope: 'disposable proof; not product integration', fullRun, evidence }, null, 2))
  } finally {
    for (const s of [server, badServer]) { s.closeAllConnections(); await new Promise(resolve => s.close(resolve)) }
    await fs.rm(root, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
