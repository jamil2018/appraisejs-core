import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import {
  apiClientIdentityApproval,
  apiClientIdentityEnvironment,
  readNativeApiClientManifest,
  type NativeApiClientResource,
  type NativeApiClientGrant,
} from './native-api-client-contract'
const exec = promisify(execFile)
const clients: NativeApiClientResource[] = [
  {
    name: 'bearerClient',
    identity: { ref: 'BEARER_TEST', kind: 'bearer' },
    requests: [{ method: 'GET', path: '/api/bearer', queryJson: '{"unit":1}' }],
  },
  {
    name: 'basicClient',
    identity: { ref: 'BASIC_TEST', kind: 'basic' },
    requests: [{ method: 'POST', path: '/api/basic', queryJson: '{}' }],
  },
]
type Action = [string, PlaywrightArtifactStep['inputs']]
const actions: Action[] = [
  [
    'api.request.get',
    { path: '/api/bearer', queryJson: '{"unit":1}', clientRef: 'bearerClient', responseName: 'bearerResult' },
  ],
  ['api.response.assert.status', { responseName: 'bearerResult', expected: 200 }],
  [
    'api.response.assert.json.equals',
    { responseName: 'bearerResult', pointer: '/outcome', expectedJson: '"accepted"' },
  ],
  [
    'api.request.post',
    { path: '/api/basic', clientRef: 'basicClient', responseName: 'basicResult', bodyJson: '{"amount":1}' },
  ],
  ['api.response.assert.status', { responseName: 'basicResult', expected: 201 }],
]
function scenario(operations: Action[] = actions) {
  return {
    caseId: 'review-auth-api',
    scenarioRevisionId: 'revision-auth',
    title: 'Owned credential API',
    apiClients: clients,
    steps: operations.map(([operationId, inputs], index) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'auth-' + index,
      action: {
        id: operationId,
        version: '1',
        definitionHash: 'sha256:' + createHash('sha256').update(operationId).digest('hex'),
      },
    })),
  }
}
const values: NativeApiClientGrant['values'] = [
  { ref: 'BEARER_TEST', kind: 'bearer', token: 'synthetic-opaque-token-A42' },
  { ref: 'BASIC_TEST', kind: 'basic', username: 'review-user-abc', password: 'fixture-private-password-xyz' },
]
it('requires exact resource, method, path, query, reviewed target and runtime identity grant, protecting exact portable native sources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'api-client-prep-'))
  try {
    for (const prepare of [preparePlaywrightArtifact, prepareSeleniumArtifact] as const) {
      const c = scenario()
      const artifact = prepare({ cases: [c], changesData: true })
      const manifest = readNativeApiClientManifest(artifact.files)!
      const scope = { projectId: 'owned', artifactHash: 'sha256:' + 'a'.repeat(64), baseUrl: 'http://127.0.0.1:9201/' }
      const grant = { approvalHash: apiClientIdentityApproval(scope, manifest).hash, values }
      expect(apiClientIdentityEnvironment(scope, manifest, grant)).toMatchObject({
        APPRAISE_NATIVE_API_CLIENT_APPROVED_ORIGIN: 'http://127.0.0.1:9201',
        APPRAISE_NATIVE_API_CLIENT_BEARER_TEST_TOKEN: 'synthetic-opaque-token-A42',
        APPRAISE_NATIVE_API_CLIENT_BASIC_TEST_USERNAME: 'review-user-abc',
      })
      expect(() =>
        apiClientIdentityEnvironment({ ...scope, baseUrl: 'http://127.0.0.1:9202/' }, manifest, grant),
      ).toThrow()
      expect(() => apiClientIdentityEnvironment(scope, manifest, { ...grant, values: [values[0]] })).toThrow()
      expect(() =>
        apiClientIdentityEnvironment(scope, manifest, { ...grant, values: [...values, values[0]] }),
      ).toThrow()
      expect(() => prepare({ cases: [c], changesData: false })).toThrow()
      expect(() => prepare({ cases: [{ ...c, apiClients: undefined }], changesData: true })).toThrow()
      expect(() =>
        prepare({
          cases: [scenario([['api.request.get', { ...actions[0][1], queryJson: '{"unit":2}' }], ...actions.slice(1)])],
          changesData: true,
        }),
      ).toThrow()
      expect(() =>
        prepare({
          cases: [scenario([['api.request.get', { ...actions[0][1], path: '/api/unreviewed' }], ...actions.slice(1)])],
          changesData: true,
        }),
      ).toThrow()
      expect(() =>
        prepare({ cases: [scenario([...actions, ['browser.navigation.goto', { url: '/ui' }]])], changesData: true }),
      ).toThrow()
      expect(() => apiClientIdentityApproval({ ...scope, baseUrl: 'https://example.com/' }, manifest)).toThrow()
      const sources = artifact.files.map(f => f.source).join('\n')
      expect(sources).not.toMatch(/synthetic-opaque-token-A42|review-user-abc|fixture-private-password-xyz/)
      expect(sources).toContain('native-api-client-runtime.cjs')
      for (const f of artifact.files.filter(f => f.path.endsWith('.cjs'))) {
        const out = path.join(root, f.path)
        await mkdir(path.dirname(out), { recursive: true })
        await writeFile(out, f.source)
        await exec(process.execPath, ['--check', out])
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30000)
