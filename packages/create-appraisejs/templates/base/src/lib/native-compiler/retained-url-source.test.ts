import { expect, it } from 'vitest'
import { compileNativePlan } from './compiler'

// These are the source file and plan digests in the command receipts of the two completed URL qualification runs.
const retained = [
  {
    target: 'playwright',
    baseUrl: 'http://127.0.0.1:37319/checkout',
    planHash: 'sha256:5f6a32e471f28ee100d0aa17606f60a0b4e82f0d99d6d729b35bc4c528d2bb39',
    sourceHash: 'sha256:80ddf68ad626ecbbf4e8f00d60f08e82d7fc08d188a46b41584871d699eb8629',
  },
  {
    target: 'selenium',
    baseUrl: 'http://127.0.0.1:36627/checkout',
    planHash: 'sha256:222c9263d55376e908b53af8eeca37160f18aecc6aa58ed8719fa446a55cbe32',
    sourceHash: 'sha256:778875ce87f3e817988797e0a0ad9c200e5748f2a5ae8f23434a6e294f3faa53',
  },
] as const

it.each(retained)(
  'preserves the executed $target v2 URL plan and script',
  ({ target, baseUrl, planHash, sourceHash }) => {
    const output = compileNativePlan(
      {
        version: 1,
        baseUrl,
        steps: [
          {
            stepId: 'qjstep_0',
            operationId: 'browser.navigation.navigate.to.environment.base.url',
            version: '1',
            inputs: {},
          },
          { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
          {
            stepId: 'qjstep_2',
            operationId: 'browser.browser.assertion.assert.full.url',
            version: '1',
            inputs: { expected: baseUrl },
          },
          {
            stepId: 'qjstep_3',
            operationId: 'browser.browser.assertion.assert.url.contains',
            version: '1',
            inputs: { expected: '/checkout' },
          },
        ],
      },
      target,
    )
    expect(output).toMatchObject({ compiler: { id: 'appraise.native', version: '2' }, planHash, sourceHash })
  },
)
