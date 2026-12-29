import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { json, readPair, save, version } from './pair.mjs'

const docsRepo = 'jamil2018/appraisejs-docs'
const repository = 'jamil2018/appraisejs-core'
const branch = 'appraise-1.0'
const docsBranch = 'appraise-1.0-docs-release'
const sha = /^[a-f0-9]{40}$/
const positive = /^[1-9][0-9]*$/

export function selectRun(input, run, artifact) {
  assert.match(input.core, sha)
  assert.match(input.docs, sha)
  assert.match(input.digest, /^[a-f0-9]{64}$/)
  for (const value of [input.run, input.attempt, input.artifact]) assert.match(value, positive)
  assert.equal(run.repository.full_name, repository)
  assert.equal(run.head_repository.full_name, repository)
  assert.equal(run.path, '.github/workflows/ci.yml')
  assert.equal(run.event, 'push')
  assert.equal(run.head_branch, branch)
  assert.equal(run.head_sha, input.core)
  assert.equal(String(run.id), input.run)
  assert.equal(String(run.run_attempt), input.attempt)
  assert.equal(run.status, 'completed')
  assert.equal(run.conclusion, 'success')
  assert.equal(String(artifact.id), input.artifact)
  assert.equal(artifact.workflow_run.id, run.id)
  assert.equal(artifact.workflow_run.head_sha, input.core)
  assert.equal(artifact.name, 'pair-' + input.run + '-' + input.attempt)
  assert.equal(artifact.expired, false)
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/)
}

export function checkPreview(preview, pins) {
  if (!preview) return { state: 'pending' }
  assert.deepEqual(preview.pins, pins, 'Preview must match both revisions, version and approved package digest')
  assert.equal(preview.state, 'reviewed')
  assert.equal(new URL(preview.url).protocol, 'https:')
  assert.match(preview.deployment, positive)
  assert(typeof preview.reviewer === 'string' && preview.reviewer.trim())
  return { state: preview.state, url: preview.url, deployment: preview.deployment, reviewer: preview.reviewer }
}

export function candidate(pair, input, preview) {
  const { manifest, digest } = pair
  assert.equal(input.digest, digest)
  assert.equal(input.core, manifest.core)
  assert.match(input.docs, sha)
  const { source } = manifest
  if (input.artifact !== 'local') {
    assert.equal(source.repository, repository)
    assert.equal(source.event, 'push')
    assert.equal(source.ref, 'refs/heads/' + branch)
    assert.equal(source.run, input.run)
    assert.equal(source.attempt, input.attempt)
    assert.equal(new Set(source.producers).size, 2)
    for (const id of source.producers) assert.match(id, positive)
  }
  const pins = { version, core: manifest.core, docs: input.docs, manifestSha256: digest }
  return {
    mode: 'rehearsal-only',
    pins,
    source,
    artifact: input.artifact,
    tag: manifest.tag,
    docs: { repository: docsRepo, branch: docsBranch, preview: checkPreview(preview, pins) },
    packages: manifest.packages.map(({ name, filename, integrity, sha256 }) => ({ name, filename, integrity, sha256 })),
  }
}

function remoteHead(repo, ref) {
  return execFileSync('git', ['ls-remote', '--exit-code', 'https://github.com/' + repo + '.git', 'refs/heads/' + ref], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).split(/\s/)[0]
}

function select(output) {
  const input = JSON.parse(process.env.INPUTS)
  assert.equal(process.env.GITHUB_REPOSITORY, repository)
  assert.equal(process.env.GITHUB_REF, 'refs/heads/' + branch)
  assert.equal(process.env.GITHUB_SHA, input.core)
  assert.match(input.run, positive)
  assert.match(input.artifact, positive)
  const api = path =>
    JSON.parse(execFileSync('gh', ['api', 'repos/' + repository + '/actions/' + path], { encoding: 'utf8' }))
  const artifact = api('artifacts/' + input.artifact)
  selectRun(input, api('runs/' + input.run), artifact)
  mkdirSync(output, { recursive: true })
  save(join(output, 'selection.json'), { input, archiveDigest: artifact.digest })
}

function handoff(dir, output) {
  const { input, archiveDigest } = json(join(output, 'selection.json'))
  const record = candidate(readPair(dir, input.digest), input, input.preview ? JSON.parse(input.preview) : null)
  assert.equal(remoteHead(repository, branch), input.core, 'Core has moved')
  assert.equal(remoteHead(docsRepo, docsBranch), input.docs, 'Docs have moved')
  save(join(output, 'candidate.json'), { ...record, archiveDigest })
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    '## Rehearsal only\n\nCore ' +
      input.core +
      ' · Docs ' +
      input.docs +
      '\n\nManifest SHA-256 ' +
      input.digest +
      ' · Preview ' +
      record.docs.preview.state +
      '\n',
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , command, dir, output] = process.argv
  if (command === 'select') select(dir)
  else if (command === 'handoff') handoff(dir, output)
  else if (command === 'local') {
    assert(!process.env.GITHUB_ACTIONS, 'Local fixtures only')
    const pair = readPair(dir)
    assert.equal(pair.manifest.source.event, 'local')
    const input = { digest: pair.digest, core: pair.manifest.core, docs: process.argv[5], artifact: 'local' }
    assert.equal(remoteHead(docsRepo, docsBranch), input.docs, 'Docs have moved')
    mkdirSync(output, { recursive: true })
    save(join(output, 'candidate.json'), candidate(pair, input, null))
  } else throw new Error('Expected select, handoff or local')
}
