import { zipBuffer } from '../zip-buffer'
import { createHash } from 'node:crypto'

import { allowChangesVariable, failureScreenshotVariable, portableTargetVariable } from '@/lib/native-compiler/compiler'
import { cucumberReporter, cucumberReportPath } from './cucumber-reporter'
import dependencyLock from './playwright-lock.json'
import packageManifest from './playwright-package.json'

export const playwrightExportDirectory = 'appraise-playwright'
export const playwrightManifestPath = playwrightExportDirectory + '/appraise-project.json'
export const playwrightRunnerPath = playwrightExportDirectory + '/tests/project.spec.cjs'
export const playwrightRegistrationLine =
  '  test(scenario.scenarioRevisionId, { tag: scenario.tags }, async ({}, testInfo) => {'
export const playwrightWorkflowPath = '.github/workflows/appraise-playwright.yml'
export const playwrightWorkflowEvents = ['push', 'schedule', 'workflow_dispatch'] as const

type ExportedCase = {
  /** The Journey that approved the test. A test made outside a Journey names its suite instead. */
  journeyId?: string
  suiteId?: string
  /** Stays the same when the test is revised, prepared again or exported again. */
  stableScenarioId: string
  scenarioRevisionId: string
  /** What the test belongs to: its brief, or its suite when no Journey made it. */
  brief: string
  title: string
  /** The approved Gherkin line for each compiled step, in order. */
  gherkinSteps: string[]
  reviewSteps: { firstLine: number }[]
  testCaseId: string
  approvedStepIds: string[]
  planHash: string
  sourceHash: string
  source: string
  runtimeStepIds?: string[]
  runtimeCollection?: { kind: string; reference: string; route: string }
  changesData?: boolean
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

const config = `const { defineConfig } = require('@playwright/test')

module.exports = defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.cjs',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 130000,
  outputDir: 'test-results',
  reporter: [['list'], ['json', { outputFile: 'test-results/report.json' }], ['./cucumber-reporter.cjs']],
})
`

const changesSkip = `    test.skip(report.status === 'SKIPPED' && !!report.reason, report.reason)
`

const runner = (changesData: boolean, live: boolean) => `const { execFile } = require('node:child_process')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const { test, expect } = require('@playwright/test')
const { scenarios } = require('../appraise-project.json')

for (const scenario of scenarios) {
${playwrightRegistrationLine}
    const screenshot = testInfo.outputPath('failed-step.png')
    const result = await new Promise(resolve => {
      execFile(
        process.execPath,
        [join(__dirname, '..', scenario.source)],
        {
          timeout: 120000,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', ${failureScreenshotVariable}: screenshot },
        },
        (error, stdout) => resolve({ code: error ? error.code : 0, stdout }),
      )
    })
    if (existsSync(screenshot))
      testInfo.attachments.push({ name: 'failed-step', path: screenshot, contentType: 'image/png' })
    let report
    try {
      report = JSON.parse(result.stdout)
    } catch {
      throw new Error('The standalone browser did not return a complete scenario report.')
    }
    await testInfo.attach('scenario-result', { body: JSON.stringify(report), contentType: 'application/json' })
    expect(report.planHash).toBe(scenario.planHash)
${changesData ? changesSkip : ''}    const failed = report.steps.find(step => step.status !== 'PASSED')
    const reason = failed
      ? [failed.stepId, failed.expected && 'expected: ' + failed.expected, failed.observed].filter(Boolean).join(' | ')
      : 'The scenario runner must pass'
    expect(result.code, reason).toBe(0)
    expect(report.status).toBe('PASSED')
${
  live
    ? `    if (scenario.runtimeStepIds) expect(report.steps.map(step => step.stepId)).toEqual(scenario.runtimeStepIds)
`
    : ''
}    expect(report.steps.map(step => step.status)).toEqual(${live ? 'scenario.steps' : 'scenario.approvedStepIds'}.map(() => 'PASSED'))
  })
}
`

// A brief can name the site it was written for. The export keeps only the page path, like the compiled steps do.
const withoutSite = (text: string) =>
  text.replace(/https?:\/\/[^\s/"'<>()]+(\/[^\s"'<>()]*)?/gi, (_, path?: string) => path ?? 'the site')
const oneLine = (text: string) => {
  const line = withoutSite(text).replace(/\s+/g, ' ').trim()
  return line.length > 200 ? line.slice(0, 199) + '…' : line
}

/** These tags are how a CI result finds its way back to AppraiseJS, so their names must not change. */
const exportTags = ({ journeyId, stableScenarioId, scenarioRevisionId }: ExportedCase) => [
  ...(journeyId ? ['@appraise-brief:' + journeyId] : []),
  '@appraise-test:' + stableScenarioId,
  '@appraise-revision:' + scenarioRevisionId,
]

function exportSteps({ gherkinSteps, reviewSteps }: ExportedCase) {
  if (gherkinSteps.length !== reviewSteps.length) throw new Error('Exported steps differ from the approved steps.')
  return gherkinSteps.map((text, index) => {
    const [, keyword, name] = /^(Given|When|Then|And|But) (.+)$/.exec(text) ?? [, 'And', text]
    return { keyword, name: oneLine(name), line: reviewSteps[index].firstLine }
  })
}

/** Only a project with a test that changes data has the setting that lets it run. */
export function githubActionsWorkflow(changesData = false) {
  const d = playwrightExportDirectory
  const allowance = `
          ${allowChangesVariable}: \${{ vars.${allowChangesVariable} }}`
  return `name: Appraise Playwright
on:
  push:
  schedule:
    - cron: '17 3 * * *'
  workflow_dispatch:
permissions:
  contents: read
jobs:
  playwright:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    defaults:
      run:
        working-directory: ${d}
    steps:
      - name: Require the address of the site to test
        if: \${{ !vars.${portableTargetVariable} }}
        working-directory: .
        run: |
          echo "::error::Set the repository variable ${portableTargetVariable} to the address of the site to test."
          exit 1
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: '22'
          cache: npm
          cache-dependency-path: ${d}/package-lock.json
      - run: npm ci
      - run: npx --no-install playwright install --with-deps chromium
      - run: npm test
        env:
          ${portableTargetVariable}: \${{ vars.${portableTargetVariable} }}${changesData ? allowance : ''}
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: appraise-playwright-results
          path: ${d}/test-results
`
}

export function playwrightProjectFiles(projectId: string, cases: ExportedCase[]) {
  if (!cases.length) throw new Error('An empty project cannot be exported.')
  const files = new Map<string, string>()
  const changesData = cases.some(item => item.changesData)
  const add = (path: string, bytes: string) => files.set(playwrightExportDirectory + '/' + path, bytes)
  const ordered = [...cases].sort((left, right) =>
    left.scenarioRevisionId < right.scenarioRevisionId
      ? -1
      : left.scenarioRevisionId === right.scenarioRevisionId
        ? 0
        : 1,
  )
  const scenarios = ordered.map((item, index) => {
    const file = 'scenarios/' + String(index + 1).padStart(3, '0') + '.cjs'
    add(file, item.source)
    const { journeyId, suiteId, scenarioRevisionId, testCaseId, approvedStepIds, planHash, sourceHash } = item
    return {
      journeyId,
      suiteId,
      scenarioRevisionId,
      testCaseId,
      brief: oneLine(item.brief),
      title: oneLine(item.title),
      tags: exportTags(item),
      steps: exportSteps(item),
      runtimeCollection: item.runtimeCollection,
      runtimeStepIds: item.runtimeStepIds,
      approvedStepIds,
      planHash,
      sourceHash,
      source: file,
    }
  })
  add(
    'appraise-project.json',
    json({
      format: 'appraise.playwright-project/v1',
      projectId,
      engine: 'playwright',
      browser: 'chromium',
      environmentVariables: [portableTargetVariable, ...(changesData ? [allowChangesVariable] : [])],
      secretNames: [],
      scenarios,
    }),
  )
  add('package.json', json(packageManifest))
  add('package-lock.json', json(dependencyLock))
  add('playwright.config.cjs', config)
  add('cucumber-reporter.cjs', cucumberReporter)
  add(
    'tests/project.spec.cjs',
    runner(
      changesData,
      cases.some(item => item.runtimeCollection),
    ),
  )
  add('.gitignore', 'node_modules/\ntest-results/\nplaywright-report/\n')
  add(
    'README.md',
    `# Run the exported project

Use Node 22. From this directory run \`npm ci\`, then \`npx --no-install playwright install chromium\`.
Set \`${portableTargetVariable}\` to the intended credential-free HTTP(S) page URL, without a query or fragment.
Tests that open a specific page use its path on the same site.
Run \`npm test\`. A failing assertion gives a nonzero exit code.

The Cucumber JSON report is at \`${cucumberReportPath}\`. It names the step that failed, with the expected and
observed values and a screenshot of the page at that moment. Every test carries these tags:

- \`@appraise-brief:…\` is the brief in AppraiseJS that the test comes from. Tests made outside a Journey have
  no brief, so they don't carry it.
- \`@appraise-test:…\` is the test. It stays the same when the test is revised or exported again.
- \`@appraise-revision:…\` is the exact version that ran.

The GitHub Actions workflow runs the same command on every push, once a day and when you start it in GitHub. Set the
repository variable \`${portableTargetVariable}\` first, under Settings > Secrets and variables > Actions > Variables.
GitHub runs the daily timer only on the default branch. Each run keeps the reports and screenshots in the
\`appraise-playwright-results\` artifact, which anyone who can read the repository can download. No credentials are required.

Review the destination paths before copying the package and workflow into a repository. If either path already exists,
review the conflict before replacing any files.

The tests act as a visitor would. A test that submits a form or places an order sends that request to the site you
chose, so point it at a test deployment. ${cases.some(item => item.runtimeCollection) ? 'Tests marked runtimeCollection in appraise-project.json read public links and titles from the configured reference path at each run. The inventory check compares all identities, titles and order. Title search uses a unique current example. Other checks keep their saved values.' : "Tests use the values saved in AppraiseJS. If the site's data changes, update\nthe test there and export it again."}
${
  changesData
    ? `
Some tests change data on the site, such as adding an item to a cart, or click and press keys, which can change it. In
AppraiseJS, Journey runs ask a person first. Nobody can be asked here, so these tests are skipped until you set \`${allowChangesVariable}\` to \`true\`. For GitHub Actions, set it as a
repository variable. Do this only for a site where the change is safe.
`
    : ''
}`,
  )
  files.set(playwrightWorkflowPath, githubActionsWorkflow(changesData))
  return files
}

export function playwrightProjectFingerprint(files: ReadonlyMap<string, string>) {
  const payload = [...files.keys()].sort().map(path => [path, files.get(path)])
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export async function deterministicPlaywrightZip(files: ReadonlyMap<string, string>) {
  const entries = [...files.keys()].sort().map(name => ({
    name,
    bytes: Buffer.from(files.get(name)!),
    date: new Date('2000-01-01T00:00:00Z'),
  }))
  return zipBuffer(entries, { store: true, forceLocalTime: false })
}
