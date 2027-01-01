import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { nativeApiClientManifest } from './native-api-client-contract'
import { nativeApiClientCiReferenceReview, nativeApiClientCiEnvironment } from './native-api-client-ci'
const manifest = nativeApiClientManifest([
  {
    caseId: 'owned-fixture',
    apiClients: [
      {
        name: 'basicClient',
        identity: { ref: 'BASIC_TEST', kind: 'basic' },
        requests: [{ method: 'POST', path: '/api/basic', queryJson: '{}' }],
      },
      {
        name: 'bearerClient',
        identity: { ref: 'BEARER_TEST', kind: 'bearer' },
        requests: [{ method: 'GET', path: '/api/bearer', queryJson: '{"unit":1}' }],
      },
    ],
    steps: [
      {
        stepId: 'a',
        operationId: 'api.request.post',
        inputs: { path: '/api/basic', clientRef: 'basicClient', responseName: 'basic', bodyJson: '{"amount":1}' },
      },
      {
        stepId: 'b',
        operationId: 'api.request.get',
        inputs: { path: '/api/bearer', queryJson: '{"unit":1}', clientRef: 'bearerClient', responseName: 'bearer' },
      },
    ],
  },
])
const scope = {
  projectId: 'owned-project',
  artifactHash: 'sha256:' + 'a'.repeat(64),
  baseUrl: 'http://127.0.0.1:49137/',
  targetReviewHash: 'sha256:' + 'b'.repeat(64),
}
it('builds deterministic value-free GitHub secret aliases only after exact CI reference approval, not an authentication or data-change grant', () => {
  const first = nativeApiClientCiReferenceReview(scope, manifest)
  expect(first).toEqual(nativeApiClientCiReferenceReview(scope, manifest))
  expect(first.value.secretReferences.map(r => r.githubSecret)).toEqual([
    'APPRAISE_API_' + 'A'.repeat(20) + '_BASIC_TEST_USERNAME',
    'APPRAISE_API_' + 'A'.repeat(20) + '_BASIC_TEST_PASSWORD',
    'APPRAISE_API_' + 'A'.repeat(20) + '_BEARER_TEST_TOKEN',
  ])
  const approved = nativeApiClientCiEnvironment(scope, manifest, first.hash)
  expect(approved.requiredBaseUrl).toBe(scope.baseUrl)
  expect(approved.requiresExplicitDataChanges).toBe(true)
  expect(approved.publicEnv).not.toHaveProperty('APPRAISE_ALLOW_CHANGES')
  expect(approved.publicEnv).not.toHaveProperty('APPRAISE_BASE_URL')
  const parsed = parse('env:\n' + approved.yamlEnvLines.map(line => '  ' + line).join('\n')) as {
    env: Record<string, string>
  }
  expect(parsed.env).toEqual({
    ...approved.publicEnv,
    ...Object.fromEntries(approved.secretReferences.map(r => [r.envName, '${{ secrets.' + r.githubSecret + ' }}'])),
  })
  expect(Object.keys(parsed.env)).toHaveLength(5)
  expect(JSON.stringify(first)).not.toContain('${{')
  expect(approved.secretReferences.every(r => /^\$\{\{ secrets\.[A-Z0-9_]+ \}\}$/.test(r.expression))).toBe(true)
  for (const changed of [
    { ...scope, artifactHash: 'sha256:' + 'c'.repeat(64) },
    { ...scope, projectId: 'other-project' },
    { ...scope, baseUrl: 'http://127.0.0.1:49138/' },
    { ...scope, targetReviewHash: 'sha256:' + 'c'.repeat(64) },
  ])
    expect(() => nativeApiClientCiEnvironment(changed, manifest, first.hash)).toThrow()
  expect(() => nativeApiClientCiEnvironment(scope, manifest, 'sha256:' + '0'.repeat(64))).toThrow()
  expect(() => nativeApiClientCiReferenceReview({ ...scope, baseUrl: 'https://external.invalid/' }, manifest)).toThrow()
  const changedManifest = structuredClone(manifest)
  changedManifest.cases[0].apiClients[0].requests[0].path = '/api/other'
  expect(() => nativeApiClientCiEnvironment(scope, changedManifest, first.hash)).toThrow()
  const forged = structuredClone(manifest)
  forged.identityRefs[0].ref = 'BASIC_TEST\nmalicious: secret'
  expect(() => nativeApiClientCiReferenceReview(scope, forged)).toThrow()
})
