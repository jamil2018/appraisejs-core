import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchCleanPublicationDraftBody } from '../../src/services/authoring/first-publication-v2-census'
import { builtInStepDefinitions, computeStepReferenceHash } from '../../packages/cucumber-runtime/src/step-definitions'

const navigateId = 'browser.navigation.navigate.to.environment.base.url'
const titleId = 'browser.browser.assertion.assert.page.title'

function invocation(id: string, inputs: Record<string, string>) {
  const definition = builtInStepDefinitions.find(item => item.identity.id === id)
  assert.ok(definition)
  return {
    step: { id, version: definition.identity.version, definitionHash: computeStepReferenceHash(definition) },
    inputs,
  }
}

function draft() {
  return {
    title: 'Local receipt title',
    description: '',
    tagIds: [],
    flowBlocks: [],
    steps: [
      {
        nodeId: 'navigate',
        order: 1,
        label: 'Navigate',
        gherkinStep: 'Given the local receipt',
        icon: 'VALIDATION',
        parameters: [],
        invocation: invocation(navigateId, {}),
      },
      {
        nodeId: 'title',
        order: 2,
        label: 'Title',
        gherkinStep: 'Then the receipt title matches',
        icon: 'VALIDATION',
        parameters: [{ name: 'expected', value: 'Receipt', type: 'STRING', order: 0 }],
        invocation: invocation(titleId, { expected: 'Receipt' }),
      },
    ],
  }
}

const matches = (content: ReturnType<typeof draft>) => matchCleanPublicationDraftBody(JSON.stringify(content))

test('review admits the exact authoring receipt pair and preserves the assertion-only service profile', () => {
  const content = draft()
  assert.match(matches(content) ?? '', /^[0-9a-f]{64}$/)
  const assertionOnly = draft()
  assertionOnly.steps.shift()
  assertionOnly.steps[0].order = 0
  assertionOnly.steps[0].parameters = []
  assert.match(matches(assertionOnly) ?? '', /^[0-9a-f]{64}$/)
})

test('review refuses explicit destinations, replacement identities, reordered steps and divergent title mirrors', () => {
  const url = draft()
  url.steps[0].invocation.inputs.url = '/'
  assert.equal(matches(url), null)
  const version = draft()
  version.steps[0].invocation.step.version = '2'
  assert.equal(matches(version), null)
  const identity = draft()
  identity.steps[1].invocation.step.definitionHash = 'sha256:' + 'f'.repeat(64)
  assert.equal(matches(identity), null)
  const reversed = draft()
  reversed.steps[0].order = 2
  reversed.steps[1].order = 1
  assert.equal(matches(reversed), null)
  const mirror = draft()
  mirror.steps[1].parameters[0].value = 'Another title'
  assert.equal(matches(mirror), null)
  const extra = draft()
  extra.steps.push({ ...extra.steps[1], nodeId: 'second-title', order: 3 })
  assert.equal(matches(extra), null)
})
