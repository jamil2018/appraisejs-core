import { publicComparisonHooks } from './public-comparison-hooks'
import type { VerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'
import { generateRunProgressHooks } from './run-progress-hooks'
import type { SelectedTestNode } from './selected-test-contract'

function assertSingleLineGherkin(value: string, label: string) {
  if (/\r|\n|\u2028|\u2029/.test(value)) throw new Error(`${label} must be a single Gherkin line.`)
}

export function generateReviewedFeature(node: SelectedTestNode) {
  const suiteByCase = new Map(node.appraiseArtifacts.testSuites.flatMap(s => s.testCaseIds.map(id => [id, s.id])))
  assertSingleLineGherkin(node.appraiseArtifacts.testSuites[0]?.name ?? node.id, 'Feature title')
  for (const testCase of node.appraiseArtifacts.testCases) {
    assertSingleLineGherkin(testCase.title, 'Scenario title')
    for (const step of testCase.steps) {
      assertSingleLineGherkin(step.gherkinStep, 'Step text')
      if (!/^(?:Given|When|Then|And|But)\s+\S/.test(step.gherkinStep))
        throw new Error('Step text must begin with an allowed Gherkin keyword.')
    }
  }
  return [
    `Feature: ${node.appraiseArtifacts.testSuites[0]?.name ?? node.id}`,
    '',
    ...node.appraiseArtifacts.testCases.flatMap(testCase => [
      `  @appraise_validation_${node.id} @ts_${suiteByCase.get(testCase.id)} @tc_${testCase.id}`,
      `  Scenario: ${testCase.title}`,
      ...[...testCase.steps].sort((left, right) => left.order - right.order).map(step => `    ${step.gherkinStep}`),
      '',
    ]),
  ].join('\n')
}

export function generateCucumberConfig(input: {
  featurePath: string
  imports: string[]
  canonicalJson(value: unknown): string
}) {
  const base = { paths: [input.featurePath], import: input.imports, publishQuiet: true }
  return `export default ${input.canonicalJson({ ...base, format: ['json:reports/cucumber.json'] })}\nexport const preflight = ${input.canonicalJson({ ...base, format: ['json:reports/preflight.json'] })}\n`
}

export function generateSupportFiles(
  runtimeImport: string,
  hooksImport: string,
  withholdTrace = false,
  policy?: VerifiedRun | VerifiedRun[],
) {
  const install = policy
    ? `import {installVerifiedRun} from '${hooksImport}'\ninstallVerifiedRun(${JSON.stringify(policy)})`
    : `import '${hooksImport}'`
  // Cucumber runs AfterStep hooks in reverse registration order. Give the initial
  // listing time to hydrate before the existing signed-out guard samples it.
  const dynamicTags = (Array.isArray(policy) ? policy : [policy])
    .filter(p => p?.dataRule || p?.searchSetup?.dataRule)
    .map(p => '@tc_' + p!.caseId)
  const readiness = dynamicTags.length
    ? `
const publicListings = new Set(${JSON.stringify(dynamicTags)})
AfterStep({ timeout: 6500 }, async function (step) {
  if (step.result?.status !== 'PASSED' || step.pickleStep.id !== step.pickle.steps[0].id ||
      !step.pickle.tags.some(tag => publicListings.has(tag.name))) return
  const page = this.page
  const url = page.url()
  const deadline = Date.now() + 5000
  try {
    await page.waitForLoadState('networkidle', {timeout: 5000})
    await page.locator('[aria-busy=true]').first().waitFor({state: 'detached', timeout: Math.max(1, deadline-Date.now())})
  } catch (error) {
    // Background traffic may never stop. The original guard still checks all
    // tracked requests, scope, access and document completeness.
    if (error.name !== 'TimeoutError') throw error
  }
  if (page.url() !== url) throw new Error('The public listing changed location while loading.')
})
`
    : ''
  const hooks = `${install}\n${generateRunProgressHooks(runtimeImport, !!policy)}${readiness}${publicComparisonHooks(runtimeImport, policy)}`
  // The imported scenario hook creates a blank context. Stop its startup trace before any test step.
  // Mark the trace stopped before awaiting so a failed stop cannot publish an archive in the After hook.
  const discardTrace = withholdTrace
    ? `const { Before } = createRequire(${JSON.stringify(runtimeImport)})('@cucumber/cucumber')
Before(async function () {
  if (!this.traceStarted) return
  this.traceStarted = false
  await this.context.tracing.stop()
})
`
    : ''
  return [
    {
      path: 'support/world.mjs',
      role: 'support' as const,
      bytes: Buffer.from(`export { CustomWorld } from '${runtimeImport}'\n`),
    },
    {
      path: 'support/hooks.mjs',
      role: 'support' as const,
      bytes: Buffer.from(withholdTrace ? `${hooks}\n${discardTrace}` : hooks),
    },
  ]
}
