import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { nativeSessionRuntimeSource } from './native-session-runtime'
import { sessionManifest } from './native-session-artifact-support'
import { nativeSessionFlowTestPlan } from './native-session-test-plans'
import {
  defaultSessionCiSecretMapping,
  sessionCiSecretReview,
  sessionCiSecretEnvironment,
} from './native-session-ci-mapping'

it('produces only reviewed exact-scope alias expressions and rejects missing, duplicate, unsafe or stale bindings', () => {
  const manifest = sessionManifest(nativeSessionFlowTestPlan().cases)
  const scope = {
    projectId: 'owned-project',
    artifactHash: 'sha256:' + 'a'.repeat(64),
    baseUrl: 'http://127.0.0.1:43217/',
    targetReviewHash: 'sha256:' + 'b'.repeat(64),
  }
  const mapping = defaultSessionCiSecretMapping(scope, manifest)
  expect(mapping.identities).toEqual([
    {
      ref: 'ROLE_A',
      usernameSecret: 'APPRAISE_SESSION_' + 'A'.repeat(20) + '_ROLE_A_USERNAME',
      passwordSecret: 'APPRAISE_SESSION_' + 'A'.repeat(20) + '_ROLE_A_PASSWORD',
    },
    {
      ref: 'ROLE_B',
      usernameSecret: 'APPRAISE_SESSION_' + 'A'.repeat(20) + '_ROLE_B_USERNAME',
      passwordSecret: 'APPRAISE_SESSION_' + 'A'.repeat(20) + '_ROLE_B_PASSWORD',
    },
  ])
  const approved = sessionCiSecretReview(scope, manifest, mapping)
  expect(
    sessionCiSecretReview(scope, manifest, { ...mapping, identities: [...mapping.identities].reverse() }).hash,
  ).toBe(approved.hash)
  const env = sessionCiSecretEnvironment(scope, manifest, mapping, approved.hash)
  expect(env).toEqual({
    APPRAISE_NATIVE_SESSION_APPROVED_REFS: '["ROLE_A","ROLE_B"]',
    APPRAISE_NATIVE_SESSION_APPROVED_ORIGIN: 'http://127.0.0.1:43217',
    APPRAISE_NATIVE_SESSION_APPROVED_TARGET: 'http://127.0.0.1:43217/',
    APPRAISE_NATIVE_IDENTITY_ROLE_A_USERNAME: '${{ secrets.' + mapping.identities[0].usernameSecret + ' }}',
    APPRAISE_NATIVE_IDENTITY_ROLE_A_PASSWORD: '${{ secrets.' + mapping.identities[0].passwordSecret + ' }}',
    APPRAISE_NATIVE_IDENTITY_ROLE_B_USERNAME: '${{ secrets.' + mapping.identities[1].usernameSecret + ' }}',
    APPRAISE_NATIVE_IDENTITY_ROLE_B_PASSWORD: '${{ secrets.' + mapping.identities[1].passwordSecret + ' }}',
  })
  for (const changed of [
    { ...scope, projectId: 'other' },
    { ...scope, artifactHash: 'sha256:' + 'c'.repeat(64) },
    { ...scope, targetReviewHash: 'sha256:' + 'd'.repeat(64) },
    { ...scope, baseUrl: 'http://127.0.0.1:43218/' },
  ])
    expect(() => sessionCiSecretEnvironment(changed, manifest, mapping, approved.hash)).toThrow(/changed|approved/)
  expect(() => sessionCiSecretReview({ ...scope, baseUrl: 'https://example.com/' }, manifest, mapping)).toThrow(
    /owned HTTP/,
  )
  expect(() =>
    sessionCiSecretReview(scope, manifest, { ...mapping, identities: mapping.identities.slice(0, 1) }),
  ).toThrow(/exact/)
  expect(() =>
    sessionCiSecretReview(scope, manifest, { ...mapping, identities: [mapping.identities[0], mapping.identities[0]] }),
  ).toThrow(/exact/)
  const repeated = structuredClone(mapping)
  repeated.identities[1].passwordSecret = repeated.identities[0].passwordSecret
  expect(() => sessionCiSecretReview(scope, manifest, repeated)).toThrow(/uniquely/)
  for (const unsafe of ['GITHUB_TOKEN', '1PASSWORD', '${{ secrets.BYPASS }}', 'UPPER;EXEC']) {
    const changed = structuredClone(mapping)
    changed.identities[0].passwordSecret = unsafe
    expect(() => sessionCiSecretReview(scope, manifest, changed)).toThrow()
  }
  const changed = structuredClone(mapping)
  changed.identities[0].passwordSecret = 'OWNER_CHOSEN_ROLE_PASSWORD'
  expect(() => sessionCiSecretEnvironment(scope, manifest, changed, approved.hash)).toThrow(/changed/)
  const alteredManifest = structuredClone(manifest)
  alteredManifest.cases[0].sessions[0].identity!.cookieName = 'anotherCookie'
  expect(() => sessionCiSecretEnvironment(scope, alteredManifest, mapping, approved.hash)).toThrow(/changed/)
})

it('standalone preflight admits only the exact full reviewed target, ref list and identity namespace', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'session-ci-preflight-'))
  const file = path.join(root, 'runtime.cjs')
  try {
    await writeFile(file, nativeSessionRuntimeSource)
    const manifest = sessionManifest(nativeSessionFlowTestPlan().cases)
    const scope = {
      projectId: 'owned-project',
      artifactHash: 'sha256:' + 'a'.repeat(64),
      baseUrl: 'http://127.0.0.1:43217/checkout',
      targetReviewHash: 'sha256:' + 'b'.repeat(64),
    }
    const mapping = defaultSessionCiSecretMapping(scope, manifest)
    const approval = sessionCiSecretReview(scope, manifest, mapping)
    const publicEnv = sessionCiSecretEnvironment(scope, manifest, mapping, approval.hash)
    const syntheticValues = Object.fromEntries(
      Object.keys(publicEnv)
        .filter(key => key.startsWith('APPRAISE_NATIVE_IDENTITY_'))
        .map((key, i) => [key, 'synthetic-only-secret-' + i]),
    )
    const valid: Record<string, string> = {
      ...publicEnv,
      ...syntheticValues,
      APPRAISE_BASE_URL: scope.baseUrl,
      APPRAISE_ALLOW_CHANGES: 'true',
    }
    const invoke = (env: Record<string, string>) =>
      spawnSync(process.execPath, ['-e', 'require(' + JSON.stringify(file) + ').preflight(["ROLE_A","ROLE_B"])'], {
        env: { ...env, NODE_ENV: 'test' },
        encoding: 'utf8',
      })
    expect(invoke(valid).status).toBe(0)
    for (const bad of [
      { ...valid, APPRAISE_BASE_URL: 'http://127.0.0.1:43218/checkout' },
      { ...valid, APPRAISE_BASE_URL: 'http://127.0.0.1:43217/other' },
      { ...valid, APPRAISE_NATIVE_SESSION_APPROVED_ORIGIN: 'http://127.0.0.1:43218' },
      { ...valid, APPRAISE_NATIVE_SESSION_APPROVED_TARGET: '' },
      { ...valid, APPRAISE_NATIVE_SESSION_APPROVED_REFS: '["ROLE_A"]' },
      { ...valid, APPRAISE_NATIVE_IDENTITY_EXTRA_USERNAME: 'other-value' },
      { ...valid, APPRAISE_NATIVE_API_CLIENT_APPROVED_REFS: '[]' },
      { ...valid, HTTP_PROXY: 'http://127.0.0.1:43218' },
      { ...valid, https_proxy: 'http://127.0.0.1:43218' },
    ]) {
      const result = invoke(bad)
      expect(result.status).toBe(1)
      expect(result.stdout + result.stderr).not.toContain('synthetic-only-secret-')
    }
    const missing: Record<string, string> = { ...valid }
    delete missing['APPRAISE_NATIVE_IDENTITY_ROLE_A_PASSWORD']
    expect(invoke(missing).status).toBe(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
