import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertDatabaseMigrationParity, verifiedDatabaseMigrations } from '../lib/migration-inventory.mjs'

export const json = file => JSON.parse(readFileSync(file, 'utf8'))
export const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
export const names = ['appraisejs', 'create-appraisejs']
export const version = json('package.json').version
const base = 'packages/create-appraisejs/templates/base'

export function save(file, data) {
  const bytes = JSON.stringify(data, null, 2) + '\n'
  try {
    writeFileSync(file, bytes, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    assert(readFileSync(file, 'utf8') === bytes, 'Receipt conflict. Start a new candidate directory.')
  }
}

export function checkProject(directory) {
  const pkg = json(join(directory, 'package.json'))
  const lock = json(join(directory, 'package-lock.json'))
  assert.equal(pkg.version, version)
  assert.equal(lock.version, version)
  assert.equal(lock.name, pkg.name)
  for (const key of ['name', 'version', 'dependencies', 'devDependencies']) {
    assert.deepEqual(lock.packages[''][key], pkg[key], directory + ' lock mismatch: ' + key)
  }
  if (names.some(name => directory === 'packages/' + name)) {
    assert.equal(directory, 'packages/' + pkg.name)
    return
  }
  assert.equal(pkg.name, 'appraise')
  assert.equal(pkg.private, true)
  for (const name of ['cucumber-runtime', 'locator-picker-companion']) {
    const internal = json(join(directory, 'packages', name, 'package.json'))
    assert.equal(internal.version, version)
    assert.equal(internal.private, true)
  }
  const runtime = readFileSync(join(directory, 'packages/cucumber-runtime/src/cli.ts'), 'utf8')
  assert(runtime.includes(".version('" + version + "')"), 'Update the internal runtime CLI and its projections')
  assertDatabaseMigrationParity(directory, verifiedDatabaseMigrations('.'))
  assert.equal(hash(join(directory, 'prisma/schema.prisma')), hash('prisma/schema.prisma'))
}

function inspectPackage(root, name) {
  const pkg = json(join(root, 'package.json'))
  assert.equal(pkg.name, name)
  assert.equal(pkg.version, version)
  assert(!pkg.private)
  assert.equal(pkg.bin[name].replace(/^\.\//, ''), 'dist/cli.js')
  const entry = join(root, 'dist/cli.js')
  assert(statSync(entry).mode & 0o111, 'Missing executable mode for ' + name)
  assert(readFileSync(entry, 'utf8').startsWith('#!/usr/bin/env node'))
  const inventory = 'packages/appraisejs/src/agent-setup-capabilities.json'
  if (name === 'appraisejs') {
    const plugin = 'codex-marketplace/plugins/appraise-quality-journey/.codex-plugin/plugin.json'
    assert.equal(json(join(root, plugin)).version, json(join('packages/appraisejs', plugin)).version)
    assert(json(join(root, plugin)).version.startsWith(version + '+codex.'))
    assert.deepEqual(json(join(root, 'dist/agent-setup-capabilities.json')), json(inventory))
    return [
      'dist/mcp/server-factory.js',
      'dist/mcp/stdio-server.js',
      'dist/mcp/http-server.js',
      'codex-marketplace/.agents/plugins/marketplace.json',
    ]
  }
  const app = join(root, 'templates/base')
  checkProject(app)
  for (const file of [
    'package.json',
    'package-lock.json',
    '.appraise-template-meta.json',
    'scripts/mcp-config.mjs',
    'scripts/print-agent-config.mjs',
    'scripts/dev-with-mcp.mjs',
  ]) {
    assert.equal(hash(join(app, file)), hash(join(base, file)), file)
  }
  assert.equal(hash(join(app, 'config/agent-setup-capabilities.json')), hash(inventory))
  return [
    'templates/base/gitignore',
    'templates/base/automation/config/environments/environments.json',
    'templates/flavors/starter/automation/steps/actions/generated/click.step.ts',
    'templates/flavors/starter/prisma/dev.db',
    'templates/flavors/blank/prisma/dev.db',
  ]
}

function describe(dir, name) {
  const filename = name + '-' + version + '.tgz'
  const file = join(dir, filename)
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')
  return { name, version, filename, size: statSync(file).size, sha256: hash(file), integrity }
}

function inspect(dir, name, checkPaths) {
  const details = describe(dir, name)
  const file = join(dir, details.filename)
  const files = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' })
    .trimEnd()
    .split('\n')
    .map(path => {
      assert(path.startsWith('package/') && !path.split('/').includes('..'))
      return path.slice('package/'.length)
    })
  checkPaths(name, files)
  const temp = mkdtempSync(join(tmpdir(), 'release-pair-'))
  try {
    execFileSync('tar', ['-xzf', file, '-C', temp])
    const root = join(temp, 'package')
    for (const path of inspectPackage(root, name)) assert(statSync(join(root, path)).size > 0, path)
    return { ...details, files: files.sort() }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function buildSource(env) {
  if (!env.GITHUB_ACTIONS)
    return {
      repository: 'local',
      event: 'local',
      ref: 'local',
      run: 'local',
      attempt: 'local',
      producers: [null, null],
    }
  return {
    repository: env.GITHUB_REPOSITORY,
    event: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF,
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    producers: [env.CLI_ARTIFACT, env.INSTALLER_ARTIFACT],
  }
}

export function recordPair(dir, checkPaths) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  const directories = ['.', ...names.map(name => 'packages/' + name), base]
  directories.forEach(checkProject)
  const locks = Object.fromEntries(directories.map(d => [d, hash(join(d, 'package-lock.json'))]))
  const core = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const env = process.env
  if (env.GITHUB_ACTIONS) assert.equal(core, env.GITHUB_SHA)
  const manifest = {
    schema: 1,
    version,
    tag: 'v' + version,
    core,
    source: buildSource(env),
    tools: {
      node: process.version,
      npm: execFileSync('npm', ['-v'], { encoding: 'utf8' }).trim(),
      platform: process.platform,
      arch: process.arch,
    },
    locks,
    migrations: hash('prisma/migration-inventory.json'),
    schemaHash: hash('prisma/schema.prisma'),
    template: json(join(base, '.appraise-template-meta.json')).inputHash,
    packages: names.map(name => inspect(dir, name, checkPaths)),
  }
  for (const pkg of manifest.packages) console.log(pkg.filename, pkg.sha256, pkg.integrity)
  save(join(dir, 'release-manifest.json'), manifest)
  const { digest } = readPair(dir)
  console.log('Verified release-manifest.json SHA-256', digest)
  return digest
}

export function readPair(dir, expectedDigest) {
  const path = join(dir, 'release-manifest.json')
  const digest = hash(path)
  if (expectedDigest) assert.equal(digest, expectedDigest, 'Unexpected release manifest')
  const manifest = json(path)
  assert.equal(manifest.schema, 1)
  assert.equal(manifest.version, version)
  assert.equal(manifest.tag, 'v' + version)
  assert.equal(manifest.core, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
  const packages = names.map(name => describe(dir, name))
  assert.deepEqual(
    manifest.packages.map(({ files, ...details }) => {
      assert(Array.isArray(files) && files.includes('dist/cli.js'))
      return details
    }),
    packages,
  )
  assert.deepEqual(readdirSync(dir).sort(), ['release-manifest.json', ...packages.map(p => p.filename)].sort())
  return { manifest, digest, archives: packages.map(p => join(dir, p.filename)) }
}
