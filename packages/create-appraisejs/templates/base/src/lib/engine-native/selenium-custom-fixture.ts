import ts from 'typescript'
import {
  computeStepReferenceHash,
  stepDefinitionContentHash,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import type { SeleniumReviewedExtension } from './selenium-custom-action'

// Synthetic already-reviewed packet for emitter qualification. Production callers must verify the DB row.
export function customSeleniumFixture() {
  const source = `import type { ActionHandler } from './contract.js'
import assert from 'node:assert/strict'
export const handler: ActionHandler = async (input, {driver, resolveLocator, baseUrl, signal, engine}) => {
  signal.throwIfAborted()
  assert.equal(engine, 'selenium')
  assert.equal(new URL(await driver.getCurrentUrl()).origin, new URL(baseUrl).origin)
  const element = await resolveLocator(input.target)
  assert.equal(await element.getProperty('textContent'), input.expected)
  assert.equal(await driver.getTitle(), 'Shipping fixture')
  return {}
}
`
  // This is a fixture preparation step, never the run/export path.
  const compiledSource = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const sourceHash = stepDefinitionContentHash(source),
    compiledHash = stepDefinitionContentHash(compiledSource)
  const definition: StepDefinition = {
    schemaVersion: '1',
    identity: { id: 'custom.shipping.assert', version: '1', status: 'ready' },
    provenance: {
      creationMethod: 'human-form',
      createdBy: 'fixture',
      createdAt: '2026-12-31T00:00:00.000Z',
      reviewedBy: 'fixture-review',
    },
    intent: {
      title: 'Assert shipping',
      description: 'Assert reviewed shipping value directly in Selenium.',
      capabilities: ['browser'],
      searchTerms: ['shipping'],
      examples: ['Check free shipping'],
    },
    inputs: [
      {
        name: 'target',
        label: 'Target',
        description: 'Reviewed element reference',
        type: 'locator',
        required: true,
        examples: ['shipping'],
        aliases: [],
      },
      {
        name: 'expected',
        label: 'Expected',
        description: 'Expected text',
        type: 'string',
        required: true,
        examples: ['Free'],
        aliases: [],
      },
    ],
    outputs: [],
    human: {
      signature: 'Verify {target} has {expected}',
      keywordCompatibility: ['Then'],
      parameterBindings: [
        { placeholder: 'target', input: 'target' },
        { placeholder: 'expected', input: 'expected' },
      ],
      groupId: 'shipping',
    },
    agent: {
      summary: 'Verify shipping text',
      usageGuidance: 'Use an exact reviewed locator.',
      examples: [{ intent: 'Shipping free', inputs: { target: 'shipping', expected: 'Free' } }],
    },
    execution: {
      kind: 'reviewed-extension',
      extensionId: 'custom.shipping.assert',
      extensionVersion: '1',
      exportName: 'handler',
      runtime: 'browser',
      sourceHash,
      compiledHash,
    },
    lifecycle: {},
  }
  const action = {
    id: definition.identity.id,
    version: definition.identity.version,
    definitionHash: computeStepReferenceHash(definition),
  }
  const extension: SeleniumReviewedExtension = {
    action,
    definition,
    source,
    compiledSource,
    sourceHash,
    compiledHash,
    artifactHash: stepDefinitionContentHash({ sourceHash, compiledHash, syntheticReviewedFixture: true }),
    exportName: 'handler',
    locatorBindings: { shipping: '#shipping' },
    engine: 'selenium',
  }
  const open = {
    stepId: 'open',
    operationId: 'browser.navigation.navigate.to.environment.base.url',
    version: '1' as const,
    inputs: {},
    action: { id: 'stock', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) },
  }
  const custom = {
    stepId: 'assert-shipping',
    operationId: action.id,
    version: '1' as const,
    reviewedExtension: true,
    inputs: { target: 'shipping', expected: 'Free' },
    action,
  }
  const plan = {
    changesData: true,
    reviewedExtensions: [extension],
    cases: [{ caseId: 'shipping', scenarioRevisionId: 'rev-1', title: 'Shipping fixture', steps: [open, custom] }],
  }
  return { extension, plan }
}
