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

test('release CI rejects browser tests that run only part of the suite', () => {
  const workflow = fixture('ci-missing-harness.yml')
  workflow.jobs['root-app'].steps.splice(2, 0, { run: 'npm run check:harness' })
  workflow.jobs['browser-tests'].strategy.matrix.machine = ['1/3', '2/3']
  assert.throws(() => validateReleaseCiWorkflow(workflow, dependabot), /Browser test CI must run machines/)
})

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
