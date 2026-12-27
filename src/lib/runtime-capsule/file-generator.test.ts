import { describe, expect, it } from 'vitest'
import { canonicalRuntimeCapsuleJson } from './contracts'
import {
  generateCucumberConfig,
  generateReviewedFeature,
  generateSupportFiles,
  reviewedExtensionPath,
} from './file-generator'

describe('runtime capsule file generators', () => {
  it('keeps the published namespaced handler ID and exact version in the run', () => {
    expect(reviewedExtensionPath('custom.visitor.greet6', '1')).toBe('extensions/custom.visitor.greet6/v1.mjs')
    expect(reviewedExtensionPath('legacy-handler', '1.2.3')).toBe('extensions/legacy-handler/v1.2.3.mjs')
  })

  it('generates exact reviewed tags and rejects multiline Gherkin fields', () => {
    const node: Parameters<typeof generateReviewedFeature>[0] = {
      id: 'validation',
      taskIds: ['task'],
      required: true,
      testCaseIds: ['case'],
      appraiseArtifacts: {
        modules: [{ id: 'module', name: 'Module' }],
        testSuites: [{ id: 'suite', name: 'Feature', moduleId: 'module', testCaseIds: ['case'] }],
        testCases: [
          {
            id: 'case',
            title: 'Scenario',
            description: '',
            steps: [{ id: 'step', order: 0, label: 'Run', gherkinStep: 'When it runs', parameters: [] }],
          },
        ],
        locatorGroups: [],
        locators: [],
      },
      astProvenance: {
        schemaVersion: '2',
        astHash: `sha256:${'0'.repeat(64)}`,
        executionAuthority: 'reviewed_publication',
        publishOperationId: 'publication-1',
        receiptHash: `sha256:${'1'.repeat(64)}`,
        runtimeInputHash: `sha256:${'2'.repeat(64)}`,
      },
      gherkinPaths: ['features/case.feature'],
      stepPaths: [],
      executable: { path: 'features/case.feature' },
      matrix: [{ browser: 'chromium', environment: 'local' }],
      expectedFailures: [],
    }
    expect(generateReviewedFeature(node)).toContain('@appraise_validation_validation @ts_suite @tc_case')
    expect(() =>
      generateReviewedFeature({
        ...node,
        appraiseArtifacts: {
          ...node.appraiseArtifacts,
          testSuites: [{ ...node.appraiseArtifacts.testSuites[0], name: 'bad\nScenario: injected' }],
        },
      }),
    ).toThrow(/single Gherkin line/)
  })

  it('emits default and named preflight ESM profiles', () => {
    const source = generateCucumberConfig({
      featurePath: 'features/a.feature',
      imports: ['bindings/a.mjs'],
      canonicalJson: canonicalRuntimeCapsuleJson,
    })
    expect(source).toContain('export default')
    expect(source).toContain('export const preflight')
    const support = generateSupportFiles('file:///runtime.js', 'file:///hooks.js')
    expect(support.map(file => file.path)).toEqual(['support/world.mjs', 'support/hooks.mjs'])
    const hooks = support.find(file => file.path === 'support/hooks.mjs')?.bytes.toString()
    expect(hooks).toMatch(/^import 'file:\/\/\/hooks.js'\n/)
    expect(hooks).toContain('appraise.runtime.step/v1')
  })

  it('registers the discard hook after runtime startup only for protected runs', () => {
    const ordinary = generateSupportFiles('file:///runtime.js', 'file:///hooks.js')[1].bytes.toString()
    const protectedHooks = generateSupportFiles('file:///runtime.js', 'file:///hooks.js', true)[1].bytes.toString()
    expect(ordinary).not.toContain('tracing.stop()')
    expect(protectedHooks.startsWith(ordinary + '\n')).toBe(true)
    expect(protectedHooks).toContain('Before(async function ()')
    expect(protectedHooks).toContain('this.traceStarted = false\n  await this.context.tracing.stop()')
  })
})
