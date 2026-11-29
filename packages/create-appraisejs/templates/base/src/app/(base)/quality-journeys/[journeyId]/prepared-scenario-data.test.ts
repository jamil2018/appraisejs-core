import { describe, expect, it } from 'vitest'

import { preparedScenarioData } from './prepared-scenario-data'

describe('preparedScenarioData', () => {
  it('keeps frozen operation order and projects only displayable inputs for the exact source revision', () => {
    const action = (
      stepId: string,
      operationId: string,
      parameters: Array<{ name: string; type: string; value: unknown }> = [],
    ) => ({
      stepId,
      operation: { id: operationId, version: '1' },
      parameters,
      testData: [],
      locatorRequirements: [],
    })
    const materialization = (sourceScenarioRevisionId: string) => ({
      status: 'MATERIALIZED',
      scenarioRevisionId: 'reviewed-revision',
      preparedCapsule: {
        id: 'frozen-preparation',
        manifestJson: JSON.stringify({
          kind: 'PREPARED_RUNTIME_CAPSULE',
          sourceScenarioRevisionId,
          steps: [
            action('navigate', 'browser.navigation.navigate.to.environment.base.url'),
            action('check', 'browser.navigation.assertion.assert.url.route.equals', [
              { name: 'route', type: 'string', value: '/account' },
              { name: 'redirect', type: 'string', value: '/account?state=never-in-client' },
              { name: 'callback', type: 'string', value: 'https://example.test/account#never-in-client' },
            ]),
            {
              ...action('check', 'browser.browser.assertion.assert.page.title', [
                { name: 'expected', type: 'string', value: 'My account' },
                { name: 'password', type: 'string', value: 'never-in-client' },
              ]),
              testData: [{ key: 'state', type: 'object', value: { internal: 'never-in-client' } }],
              locatorRequirements: [
                { parameterName: 'target', locatorId: 'account-heading' },
                { parameterName: 'reviewedTarget', reviewedSelector: { selector: 'css=#never-in-client' } },
              ],
            },
          ],
        }),
      },
    })
    const revision = (scenarioRevisionId: string, title: string) => ({
      scenarioRevisionId,
      stableScenarioId: 'account',
      behavioralIntentJson: JSON.stringify({
        title,
        steps: [
          { stepId: 'navigate', action: 'Open the app', expected: 'The app is loaded' },
          { stepId: 'check', action: 'Confirm access', expected: 'Account is visible' },
        ],
      }),
    })

    const [scenario] = preparedScenarioData(
      [materialization('reviewed-revision'), materialization('unrelated-revision')],
      [revision('reviewed-revision', 'Original intent'), revision('new-revision', 'Future intent')],
    )
    expect(scenario).toMatchObject({ title: 'Original intent', steps: [{ id: 'navigate' }, { id: 'check' }] })
    expect(scenario.operations.map(item => [item.stepId, item.operationId])).toEqual([
      ['navigate', 'browser.navigation.navigate.to.environment.base.url'],
      ['check', 'browser.navigation.assertion.assert.url.route.equals'],
      ['check', 'browser.browser.assertion.assert.page.title'],
    ])
    expect(scenario.operations[1]?.inputs).toMatchObject([
      { name: 'route', value: '"/account"' },
      { name: 'redirect', value: 'URL with private components' },
      { name: 'callback', value: 'URL with private components' },
    ])
    expect(scenario.operations[2]).toMatchObject({
      title: 'Assert page title',
      signature: [{ name: 'expected', type: 'string', optional: false }],
      inputs: [
        { name: 'expected', value: '"My account"' },
        { name: 'password', value: 'Hidden value' },
        { name: 'state', value: 'Structured input' },
        { name: 'target', value: 'account-heading' },
        { name: 'reviewedTarget', value: 'Reviewed runtime selector' },
      ],
    })
    expect(JSON.stringify(scenario)).not.toContain('never-in-client')
  })
})
