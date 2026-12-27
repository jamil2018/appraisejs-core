import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { compilePortablePlaywrightPlan, nativeOperation } from '@/lib/native-compiler/compiler'
import { parseCucumberReport } from '@/lib/test-run/report-parser'
import { cucumberReportPath } from './cucumber-reporter'
import { playwrightProjectFiles } from './playwright-project'

/** One approved title check. `revision` changes with every revision of the test, `test` never does. */
function check(test: string, revision: string, title: string, changesData = false) {
  const step = (stepId: string, operationId: string, inputs = {}) => ({
    stepId,
    operationId,
    version: '1' as const,
    inputs,
  })
  return {
    ...compilePortablePlaywrightPlan(
      [step('open', nativeOperation.navigate), step('title', nativeOperation.title, { expected: title })],
      changesData,
    ),
    changesData,
    journeyId: 'qjy_shop',
    stableScenarioId: test,
    scenarioRevisionId: revision,
    testCaseId: 'case-' + test,
    approvedStepIds: ['open', 'title'],
    brief: 'Check the shop at http://127.0.0.1:4000/shop\nand its title',
    title: 'Title is ' + title,
    gherkinSteps: ['Given I open http://127.0.0.1:4000/shop', 'Then the title is shown'],
  }
}

const origin = createServer((_, response) =>
  response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Shop</title><h1>Shop</h1>'),
)
let directory: string
beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'appraise-cucumber-report-'))
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
})
afterAll(async () => {
  origin.close()
  await rm(directory, { recursive: true, force: true })
})

/** Runs the exported project the way its workflow does, and reads the report with AppraiseJS's own reader. */
async function runExport(name: string, site: string) {
  const root = path.join(directory, name)
  const files = playwrightProjectFiles('project', [
    check('scenario_pass', 'revision-1', 'Shop'),
    check('scenario_fail', 'revision-2', 'Bakery'),
    check('scenario_change', 'revision-3', 'Shop', true),
  ])
  for (const [file, text] of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), text)
  }
  const cwd = path.join(root, 'appraise-playwright')
  await symlink(path.resolve('node_modules'), path.join(cwd, 'node_modules'))
  const args = ['node_modules/@playwright/test/cli.js', 'test', '--config=playwright.config.cjs']
  const env = { ...process.env, NODE_OPTIONS: '', APPRAISE_ALLOW_CHANGES: '', APPRAISE_BASE_URL: site }
  const code = await new Promise(resolve =>
    execFile(process.execPath, args, { cwd, env }, error => resolve(error ? error.code : 0)),
  )
  const report = path.join(cwd, cucumberReportPath)
  const [feature] = JSON.parse(await readFile(report, 'utf8'))
  const { features } = await parseCucumberReport(report)
  expect(features).toHaveLength(1)
  return { code, feature, parsed: features[0] }
}

it('reports each test with its tags, and the failed step with what was seen and a screenshot', async () => {
  const site = 'http://127.0.0.1:' + (origin.address() as AddressInfo).port
  const { code, feature, parsed } = await runExport('assertion', site)
  expect(code).toBe(1)
  expect(parsed.name).toBe('Check the shop at /shop and its title')
  const [passed, failed, skipped] = parsed.scenarios
  expect(passed.steps.map(step => step.status)).toEqual(['passed', 'passed'])
  expect(failed.name).toBe('Title is Bakery')
  expect(failed.tags.map(tag => tag.name)).toEqual([
    '@appraise-brief:qjy_shop',
    '@appraise-test:scenario_fail',
    '@appraise-revision:revision-2',
  ])
  expect(failed.steps).toMatchObject([
    { keyword: 'Given', name: 'I open /shop', status: 'passed' },
    { keyword: 'Then', name: 'the title is shown', status: 'failed' },
  ])
  expect(failed.steps[1].errorMessage).toBe('The check failed.\nExpected: Bakery\nObserved: Shop')
  const [screenshot] = feature.elements[1].steps[1].embeddings
  expect(screenshot.mime_type).toBe('image/png')
  expect(Buffer.from(screenshot.data, 'base64').subarray(1, 4).toString()).toBe('PNG')
  expect(skipped.steps.map(step => step.status)).toEqual(['skipped', 'skipped'])
  expect(skipped.hooks[0].errorMessage).toContain('APPRAISE_ALLOW_CHANGES=true')
}, 60_000)

it('reports a test that failed before its first step as failed', async () => {
  const { code, parsed } = await runExport('address', 'not an address')
  expect(code).toBe(1)
  const [{ hooks, steps }] = parsed.scenarios
  expect(steps.map(step => step.status)).toEqual(['skipped', 'skipped'])
  expect(hooks).toMatchObject([
    { keyword: 'Before', status: 'failed', errorMessage: expect.stringContaining('Check the site address') },
  ])
}, 60_000)
