import type { StepDefinition } from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'

export function definition(
  id = 'browser.navigation.open',
  signature = 'I wait for {timeout} milliseconds',
): StepDefinition {
  return {
    schemaVersion: '1',
    identity: { id, version: '1', status: 'draft' },
    provenance: {
      creationMethod: 'human-form',
      createdBy: 'author@example.test',
      createdAt: '2026-07-22T00:00:00.000Z',
    },
    intent: {
      title: 'Wait with timeout',
      description: 'Waits for a bounded number of milliseconds.',
      capabilities: ['browser.navigation'],
      searchTerms: ['wait'],
      examples: ['Wait briefly.'],
    },
    inputs: [
      {
        name: 'timeout',
        label: 'Timeout',
        description: 'The bounded wait duration in milliseconds.',
        type: 'number',
        required: true,
        examples: [1000],
        aliases: [],
        constraints: { minimum: 0, maximum: 300000 },
      },
    ],
    outputs: [],
    human: {
      signature,
      keywordCompatibility: ['When'],
      parameterBindings: [{ placeholder: 'timeout', input: 'timeout' }],
      groupId: 'navigation',
    },
    agent: {
      summary: 'Wait for a bounded interval.',
      usageGuidance: 'Use when a deterministic browser wait is required.',
      examples: [{ intent: 'Wait briefly', inputs: { timeout: 1000 } }],
    },
    execution: {
      kind: 'operation',
      handlerId: 'browser.waits.timeout',
      handlerVersion: '1',
      runtime: 'browser',
    },
    lifecycle: {},
  }
}
