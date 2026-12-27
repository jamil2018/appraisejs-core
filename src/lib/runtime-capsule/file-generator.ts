import {
  stepDefinitionIdSchema,
  stepDefinitionVersionSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import type { VerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'
import { generateRunProgressHooks } from './run-progress-hooks'
import type { SelectedTestNode } from './selected-test-contract'

// Reviewed handlers use namespaced Step Definition IDs, unlike opaque run and project IDs.
export function reviewedExtensionPath(id: string, version: string) {
  const name = stepDefinitionIdSchema.max(80).parse(id)
  return `extensions/${name}/v${stepDefinitionVersionSchema.parse(version)}.mjs`
}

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
  const hooks = `${install}\n${generateRunProgressHooks(runtimeImport, !!policy)}`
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
