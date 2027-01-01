import { expect, it } from 'vitest'
import { parseNativeApiClientConfiguration, applyNativeApiClientConfiguration } from './native-api-client-authoring'
import { nativeCiExecutionChoice } from './ci-eligibility'
import { engineNativePlanSchema } from './artifact'
const config = [
  {
    name: 'client',
    identity: { ref: 'OWNED_TEST', kind: 'bearer' },
    requests: [{ method: 'GET', path: '/api/items', queryJson: '{}' }],
  },
]
it('authoring stores only explicit identity references, preserves plan scope and refuses mixed or stale actions', () => {
  const parsed = parseNativeApiClientConfiguration(JSON.stringify(config))!
  expect(parsed).toEqual(config)
  for (const input of [
    [{ ...config[0], token: 'synthetic-secret' }],
    [{ ...config[0], identity: { ...config[0].identity, password: 'synthetic-secret' } }],
    [{ ...config[0], requests: [{ method: 'GET', path: 'https://unreviewed.invalid/', queryJson: '{}' }] }],
  ])
    expect(() => parseNativeApiClientConfiguration(JSON.stringify(input))).toThrow(/Invalid API client declaration/)
  const steps = [
    {
      stepId: 's',
      version: '1' as const,
      operationId: 'api.request.get',
      inputs: { path: '/api/items', clientRef: 'client', responseName: 'items' },
      action: { id: 'api.request.get', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    },
  ]
  const c = { caseId: 'fixture', scenarioRevisionId: 'r', title: 'Owned fixture', apiClients: parsed, steps }
  expect(applyNativeApiClientConfiguration(c)).toEqual(config)
  expect(engineNativePlanSchema.parse({ cases: [c], changesData: true }).cases[0].apiClients).toEqual(config)
  expect(() =>
    applyNativeApiClientConfiguration({
      ...c,
      steps: [{ ...steps[0], inputs: { ...steps[0].inputs, path: '/api/other' } }],
    }),
  ).toThrow()
  expect(() => applyNativeApiClientConfiguration({ ...c, flow: {} })).toThrow()
  expect(() => applyNativeApiClientConfiguration({ ...c, sessions: [] })).toThrow()
  expect(
    nativeCiExecutionChoice({
      policyScope: 'http-loopback-origin-method-v1',
      targetReviewJson: null,
      targetReviewHash: null,
      apiClientIdentityApprovalHash: 'sha256:' + 'b'.repeat(64),
    }),
  ).toBeNull()
})
