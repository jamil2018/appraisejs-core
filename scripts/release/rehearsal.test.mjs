import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkPreview, selectRun } from './candidate.mjs'
import { acceptance, simulate, stages } from './rehearse.mjs'
import { checkDeployment, checkInstructions } from './preview.mjs'
import { save } from './pair.mjs'

const input = {
  core: 'a'.repeat(40),
  docs: 'b'.repeat(40),
  digest: 'c'.repeat(64),
  run: '22',
  attempt: '1',
  artifact: '33',
}
const repository = { full_name: 'jamil2018/appraisejs-core' }
const run = {
  repository,
  head_repository: repository,
  path: '.github/workflows/ci.yml',
  event: 'push',
  head_branch: 'appraise-1.0',
  head_sha: input.core,
  id: 22,
  run_attempt: 1,
  status: 'completed',
  conclusion: 'success',
}
const artifact = {
  workflow_run: { id: 22, head_sha: input.core },
  id: 33,
  name: 'pair-22-1',
  expired: false,
  digest: 'sha256:' + input.digest,
}
const pins = { core: input.core, docs: input.docs, manifestSha256: input.digest, version: '1.2.3' }
const record = {
  mode: 'rehearsal-only',
  pins,
  docs: { preview: { state: 'pending' } },
  packages: [{ integrity: 'cli' }, { integrity: 'installer' }],
}

test('only a successful matching push and its retained immutable pair qualify', () => {
  selectRun(input, run, artifact)
  for (const patch of [
    { event: 'pull_request' },
    { head_sha: input.docs },
    { head_branch: 'main' },
    { run_attempt: 2 },
    { conclusion: 'cancelled' },
    { path: 'wrong' },
    { head_repository: { full_name: 'fork' } },
  ]) {
    assert.throws(() => selectRun(input, { ...run, ...patch }, artifact))
  }
  for (const patch of [{ id: 44 }, { name: 'pair-22-2' }, { expired: true }, { workflow_run: { id: 99 } }]) {
    assert.throws(() => selectRun(input, run, { ...artifact, ...patch }))
  }
})

test('a preview must bind both full pins, version and package identity', () => {
  const review = {
    state: 'reviewed',
    pins,
    reviewer: 'fixture',
    url: 'https://example.invalid/preview',
    deployment: '4312',
  }
  assert.equal(checkPreview(review, pins).state, 'reviewed')
  assert.equal(checkPreview(null, pins).state, 'pending')
  for (const field of Object.keys(pins)) assert.throws(() => checkPreview(review, { ...pins, [field]: 'other' }))
})

test('review evidence requires the successful preview for the exact docs deployment', () => {
  const url = 'https://example.invalid'
  const reviewed = { pins, docs: { preview: { deployment: '123', url } } }
  const deployment = { id: 123, sha: pins.docs, environment: 'Preview' }
  const status = { state: 'success', environment_url: url }
  assert.equal(checkDeployment(reviewed, deployment, status), url)
  for (const patch of [{ sha: input.core }, { id: 456 }, { environment: 'Production' }])
    assert.throws(() => checkDeployment(reviewed, { ...deployment, ...patch }, status))
  for (const patch of [{ state: 'inactive' }, { environment_url: 'https://different.invalid' }])
    assert.throws(() => checkDeployment(reviewed, deployment, { ...status, ...patch }))
})

test('installation link, active clipboard checkout and npm example must agree', () => {
  const repo = 'https://github.com/jamil2018/appraisejs-core'
  const link = repo + '/tree/' + pins.core
  const example = 'npx create-appraisejs@' + pins.version
  const copy = [
    'git clone --branch appraise-1.0 --single-branch ' + repo + '.git',
    'cd appraisejs-core',
    'git switch --detach ' + pins.core,
    'npm ci',
    'npm --prefix packages/appraisejs ci',
    'npm --prefix packages/create-appraisejs ci',
    'npm run setup-env',
  ].join('\n')
  const notice = 'The app, CLI and scaffolder in this checkout are version 1.2.3. Recording at 4d56803.'
  assert.equal(checkInstructions(pins, [link], [], copy, notice).version, pins.version)
  assert.throws(() => checkInstructions(pins, [link], [], copy))
  assert.throws(() => checkInstructions(pins, [link], [example], copy, notice.replace('1.2.3', '1.2.4')))
  assert.throws(() => checkInstructions(pins, [link], ['npx create-appraisejs@latest'], copy, notice))
  assert.equal(checkInstructions(pins, [link], [example], copy).link, link)
  assert.throws(() => checkInstructions(pins, [link], [example], copy.replace(pins.core, input.docs)))
  assert.throws(() => checkInstructions(pins, [link + '0'], [example], copy))
  assert.throws(() => checkInstructions(pins, [link], ['npx create-appraisejs@latest'], copy))
})

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'simulation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

for (const stop of ['publish-cli', 'publish-installer', 'tag', 'latest-cli', 'github-release']) {
  test('resume after ' + stop + ' without replaying successful effects', t => {
    const dir = workspace(t)
    assert.throws(() => simulate(dir, record, stop), /Simulated interruption/)
    const folder = join(dir, 'simulation')
    const before = readdirSync(folder).map(file => [file, statSync(join(folder, file)).mtimeMs])
    assert.equal(simulate(dir, record), stages.length - stages.indexOf(stop) - 1)
    assert.equal(simulate(dir, record), 0)
    for (const [file, time] of before) assert.equal(statSync(join(folder, file)).mtimeMs, time)
    assert.throws(() => simulate(dir, { ...record, pins: { ...pins, docs: 'changed' } }), /conflict/)
    writeFileSync(join(folder, 'publish-cli.json'), 'mismatch')
    assert.throws(() => simulate(dir, record), /conflict/)
  })
}

test('acceptance requires matching consumer evidence and never grants publication', t => {
  const dir = workspace(t)
  const evidence = { manifestSha256: input.digest, reportReopened: true, cli: pins.version, mcp: pins.version }
  save(join(dir, 'starter.json'), { ...evidence, flavor: 'starter' })
  assert.throws(() => acceptance(dir, record))
  save(join(dir, 'blank.json'), { ...evidence, flavor: 'blank' })
  const result = acceptance(dir, record)
  assert(result.pending.includes('native Windows'))
  assert(result.pending.includes('docs preview review'))
  assert.equal(result.acceptedForPublication, false)
  const reviewed = { ...record, docs: { preview: { state: 'reviewed', url: 'https://example.invalid' } } }
  assert.throws(() => acceptance(dir, reviewed))
  assert.throws(() => acceptance(dir, { ...record, pins: { ...pins, manifestSha256: 'different' } }))
})

test('a gap blocks resume before filling in a missing write', t => {
  const dir = workspace(t)
  simulate(dir, record)
  const file = join(dir, 'simulation', 'publish-cli.json')
  rmSync(file)
  assert.throws(() => simulate(dir, record), /Non-contiguous/)
  assert.throws(() => statSync(file), /ENOENT/)
})
