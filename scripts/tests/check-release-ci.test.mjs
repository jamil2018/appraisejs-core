import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import YAML from 'yaml'

import { validateReleaseCiWorkflow } from '../check-release-ci.mjs'

const scriptsDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const fixture = name => YAML.parse(fs.readFileSync(path.join(scriptsDir, 'fixtures', name), 'utf8'))
const dependabot = {
  updates: [
    { 'package-ecosystem': 'npm', directory: '/' },
    { 'package-ecosystem': 'npm', directory: '/packages/appraisejs' },
    { 'package-ecosystem': 'npm', directory: '/packages/create-appraisejs' },
  ],
}

test('release CI rejects a workflow without the ordered harness gate', () => {
  assert.throws(
    () => validateReleaseCiWorkflow(fixture('ci-missing-harness.yml'), dependabot),
    /Root CI must run the harness check after root\/package dependency installation/,
  )
})

for (const [name, change] of [
  ['missing', { run: 'echo skipped' }],
  ['warning-tolerant', { run: 'npm run lint' }],
  ['conditional', { if: false }],
  ['non-blocking', { 'continue-on-error': true }],
]) {
  test(`release CI rejects a ${name} lint step`, () => {
    const workflow = fixture('ci-missing-harness.yml')
    const lint = workflow.jobs['root-app'].steps.find(step => step.run === 'npm run lint -- --max-warnings=0')
    Object.assign(lint, change)
    assert.throws(() => validateReleaseCiWorkflow(workflow, dependabot), /Root CI must fail on any ESLint warning/)
  })
}

for (const [name, shard] of [
  ['a missing shard', [1, 2]],
  ['a skipped shard number', [1, 3, 4]],
  ['no shards', []],
]) {
  test(`release CI rejects unit tests with ${name}`, () => {
    const workflow = fixture('ci-missing-harness.yml')
    workflow.jobs['root-app'].steps.splice(2, 0, { run: 'npm run check:harness' })
    workflow.jobs['unit-tests'].strategy.matrix.shard = shard
    assert.throws(() => validateReleaseCiWorkflow(workflow, dependabot), /Unit test CI must/)
  })
}

test('release CI rejects a workflow without the capsule-only cutover gate', () => {
  const workflow = fixture('ci-missing-harness.yml')
  workflow.jobs['root-app'].steps.splice(2, 0, { run: 'npm run check:harness' })

  assert.throws(
    () => validateReleaseCiWorkflow(workflow, dependabot),
    /Security CI must enforce the capsule-only cutover guard/,
  )
})

test('release CI rejects a workflow without the release branch quality ratchet', () => {
  const workflow = fixture('ci-missing-harness.yml')
  workflow.jobs['root-app'].steps.splice(2, 0, { run: 'npm run check:harness' })
  workflow.jobs['security-and-quality'].steps.push({ run: 'npm run release:check:capsule-cutover' })

  assert.throws(
    () => validateReleaseCiWorkflow(workflow, dependabot),
    /Security CI must compare against the pull request base/,
  )
})

for (const event of ['push', 'pull_request']) {
  test(`release CI rejects a stale ${event} branch filter`, () => {
    const workflow = fixture('ci-missing-harness.yml')
    workflow.on[event].branches = ['main', 'appraise-0.5']
    assert.throws(() => validateReleaseCiWorkflow(workflow, dependabot), {
      message: `CI must run for ${event} on appraise-1.0.`,
    })
  })
}

const actual = name => YAML.parse(fs.readFileSync(path.join(scriptsDir, '../.github/workflows', name), 'utf8'))
for (const name of ['windows-providers', 'verify-pair']) {
  test('release aggregate cannot omit or tolerate ' + name, () => {
    const ci = actual('ci.yml')
    ci.jobs['release-check'].needs = ci.jobs['release-check'].needs.filter(id => id !== name)
    assert.throws(() => validateReleaseCiWorkflow(ci, dependabot), /does not require/)
    ci.jobs['release-check'].needs.push(name)
    ci.jobs[name]['continue-on-error'] = true
    assert.throws(() => validateReleaseCiWorkflow(ci, dependabot), /optional job/)
  })
}
test('rehearsal is manually selected, read-only and consumes both flavors', () => {
  const workflow = actual('candidate.yml')
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.deepEqual(workflow.permissions, { actions: 'read', contents: 'read' })
  assert.deepEqual(workflow.jobs.consumer.strategy.matrix.flavor, ['starter', 'blank'])
  assert.deepEqual(workflow.jobs['candidate-report'].needs, ['select', 'consumer'])
  for (const job of Object.values(workflow.jobs)) {
    assert.equal(job.permissions, undefined)
    assert.equal(job.environment, undefined)
    for (const step of job.steps)
      assert.doesNotMatch(step.run ?? '', /npm (publish|dist-tag|pack)|gh release|git (push|tag)|npm run build/)
  }
})
