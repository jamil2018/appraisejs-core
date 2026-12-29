import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { checkProject, json, readPair, save, version } from './pair.mjs'
import { createRequire } from 'node:module'
import { verifyPreview } from './preview.mjs'
import { probe } from './probe.mjs'

const [dir, digest, flavor, output] = process.argv.slice(2)
assert(['starter', 'blank'].includes(flavor))
assert.match(digest, /^[0-9a-f]{64}$/)
const {
  manifest,
  archives: [cli, installer],
} = readPair(resolve(dir), digest)
const root = mkdtempSync(join(tmpdir(), 'appraise-candidate-'))
const app = join(root, 'First project')
delete process.env.DATABASE_URL
delete process.env.NODE_PATH
process.env.HOME = root
process.env.npm_config_cache = join(root, 'npm-cache')
process.env.npm_config_audit = 'false'
process.env.npm_config_fund = 'false'
process.env.NEXT_TELEMETRY_DISABLED = '1'
try {
  const installed = execFileSync(
    'npm',
    ['exec', '--yes', '--package=' + installer, '--', 'create-appraisejs', '--version'],
    { cwd: root, encoding: 'utf8' },
  )
  assert.equal(installed.trim(), version)
  execFileSync('python3', [resolve('scripts/release/scaffold.py'), installer, cli, flavor], {
    cwd: root,
    stdio: 'inherit',
    timeout: 1800000,
  })
  checkProject(app)
  assert(existsSync(join(app, '.gitignore')))
  assert(existsSync(join(app, 'prisma/dev.db')))
  assert.equal(existsSync(join(app, 'automation/steps/actions/generated/click.step.ts')), flavor === 'starter')
  if (flavor === 'blank') {
    execFileSync('npm', ['run', 'setup'], { cwd: app, stdio: 'inherit' })
    assert(!existsSync(join(app, 'node_modules/appraisejs')))
  }
  // Managed browser workers resolve the OS account cache, independent of the installer's HOME.
  process.env.HOME = userInfo().homedir
  delete process.env.PLAYWRIGHT_BROWSERS_PATH
  delete process.env.XDG_CACHE_HOME
  const { chromium } = createRequire(join(app, 'package.json'))('playwright')
  if (!existsSync(chromium.executablePath()))
    execFileSync('npm', ['run', 'install-playwright', '--', 'chromium'], { cwd: app, stdio: 'inherit' })
  const result = await probe(app, flavor, cli, 3493)
  const record = json(join(output, 'candidate.json'))
  assert.equal(record.pins.manifestSha256, digest)
  if (flavor === 'starter' && record.docs.preview.state === 'reviewed')
    result.preview = await verifyPreview(chromium, record)
  const installedCli = json(join(app, 'package-lock.json')).packages['node_modules/appraisejs']
  assert.equal(installedCli.integrity, manifest.packages[0].integrity)
  assert.equal(installedCli.version, version)
  assert(installedCli.resolved.startsWith('file:'))
  save(join(output, flavor + '.json'), {
    ...result,
    manifestSha256: digest,
    platform: process.platform,
    node: process.version,
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
