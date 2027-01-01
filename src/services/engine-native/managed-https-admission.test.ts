import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, chmod, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it, expect, vi } from 'vitest'
import {
  ownedNativeTargetScope,
  ownedNativeTrustHash,
  readOwnedNativeHttpsTrust,
  readDirectNativeHttpsTrust,
  nativeDirectTargetOrigin,
} from './managed-https-admission'
import { qualityJourneyExecutionConsentScopeSchema } from '@/lib/quality-journey/execution-contracts'
const exec = promisify(execFile)
it.skipIf(process.platform === 'win32')(
  'binds private owned HTTPS CA/leaf public digest and rejects a rotated leaf or unsafe file',
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'native-tls-trust-'))
    try {
      await chmod(dir, 0o700)
      for (const name of ['ca', 'certificate', 'rotated']) {
        await exec('openssl', [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          path.join(dir, name + '.key'),
          '-out',
          path.join(dir, name + '.pem'),
          '-days',
          '1',
          '-subj',
          '/CN=' + name,
        ])
        await chmod(path.join(dir, name + '.pem'), 0o600)
      }
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_POLICY', undefined)
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', undefined)
      vi.stubEnv('APPRAISE_NATIVE_FIXTURE_ORIGIN', 'https://127.0.0.1:44317')
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_MANAGED_HTTPS_QUALIFICATION', '1')
      vi.stubEnv('APPRAISE_NATIVE_HTTPS_POLICY', 'owned-loopback-ca-v1')
      vi.stubEnv('APPRAISE_NATIVE_HTTPS_DIRECTORY', dir)
      const expected = ownedNativeTrustHash(
        await readFile(path.join(dir, 'ca.pem')),
        await readFile(path.join(dir, 'certificate.pem')),
      )
      expect(await ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).toEqual({
        origin: 'https://127.0.0.1:44317',
        https: true,
        trustHash: expected,
      })
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', 'ephemeral-exact-origin-cookie-v1')
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).rejects.toThrow()
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', undefined)
      await expect(ownedNativeTargetScope('https://127.0.0.1:44318/checkout')).rejects.toThrow()
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/?token=x')).rejects.toThrow()
      await writeFile(path.join(dir, 'certificate.pem'), await readFile(path.join(dir, 'rotated.pem')), { mode: 0o600 })
      const changed = await ownedNativeTargetScope('https://127.0.0.1:44317/checkout')
      expect(changed.https && changed.trustHash).not.toBe(expected)
      await rm(path.join(dir, 'certificate.pem'))
      await symlink(path.join(dir, 'rotated.pem'), path.join(dir, 'certificate.pem'))
      await expect(readOwnedNativeHttpsTrust(dir)).rejects.toThrow()
    } finally {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  },
  30000,
)
it('requires exact per-source HTTPS public trust digest in fresh consent without affecting old HTTP scope', () => {
  const h = 'sha256:' + 'a'.repeat(64),
    id = 'capsule1'
  const base = {
    schemaVersion: 'appraise.quality-journey/v1',
    checkpoint: 'START_EXECUTION:env:CHROMIUM',
    nativeTarget: 'selenium',
    targetProjectId: 'proj',
    targetFingerprint: 'target',
    environmentSnapshotHash: h,
    executionInputsHash: h,
    preparedRuntimeCapsuleIds: [id],
    actions: ['READ'],
    resourceHashes: {},
    nativeSourceHashes: { [id]: h },
  }
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'http-loopback-per-request-v1' },
    }).success,
  ).toBe(true)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-loopback-per-request-v1' },
    }).success,
  ).toBe(false)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-loopback-per-request-v1' },
      nativeTlsTrustHashes: { [id]: h },
    }).success,
  ).toBe(true)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-direct-authorized-read-v1' },
      nativeTlsTrustHashes: { [id]: h },
    }).success,
  ).toBe(true)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-direct-authorized-per-request-v1' },
    }).success,
  ).toBe(false)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-direct-session-authorized-per-request-v1' },
      nativeTlsTrustHashes: { [id]: h },
    }).success,
  ).toBe(true)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-direct-session-authorized-read-v1' },
    }).success,
  ).toBe(false)
  expect(
    qualityJourneyExecutionConsentScopeSchema.safeParse({
      ...base,
      nativePolicyScopes: { [id]: 'https-loopback-get-head-v1' },
      nativeTlsTrustHashes: { wrong: h },
    }).success,
  ).toBe(false)
})

it.skipIf(process.platform !== 'linux')(
  'admits exact anonymous direct HTTPS trust without a server key and refuses mode/origin substitution',
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'native-direct-public-ca-'))
    try {
      await chmod(dir, 0o700)
      const ca = path.join(dir, 'ca.pem')
      await exec('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        path.join(dir, 'discarded.key'),
        '-out',
        ca,
        '-days',
        '1',
        '-subj',
        '/CN=Native direct root',
      ])
      await chmod(ca, 0o600)
      await rm(path.join(dir, 'discarded.key'))
      vi.stubEnv('APPRAISE_NATIVE_HTTPS_POLICY', undefined)
      vi.stubEnv('APPRAISE_NATIVE_HTTPS_DIRECTORY', undefined)
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', undefined)
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_POLICY', 'authorized-request-v1')
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_MANAGED_DIRECT_HTTPS_QUALIFICATION', '1')
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_ORIGIN', 'https://127.0.0.1:44317')
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE', ca)
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK', '1')
      const trustHash = await readDirectNativeHttpsTrust(ca)
      expect(await ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).toEqual({
        origin: 'https://127.0.0.1:44317',
        https: true,
        direct: true,
        trustHash,
      })
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', 'ephemeral-exact-origin-cookie-v1')
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).rejects.toThrow()
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_DIRECT_HTTPS_SESSION_QUALIFICATION', '1')
      expect(await ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).toEqual({
        origin: 'https://127.0.0.1:44317',
        https: true,
        direct: true,
        session: true,
        trustHash,
      })
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', 'wrong-policy')
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).rejects.toThrow()
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', undefined)
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_DIRECT_HTTPS_SESSION_QUALIFICATION', undefined)
      await expect(ownedNativeTargetScope('https://127.0.0.1:44318/checkout')).rejects.toThrow()
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/?token=x')).rejects.toThrow()
      vi.stubEnv('APPRAISE_NATIVE_HTTPS_POLICY', 'owned-loopback-ca-v1')
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).rejects.toThrow()
      vi.stubEnv('APPRAISE_NATIVE_HTTPS_POLICY', undefined)
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK', undefined)
      await expect(ownedNativeTargetScope('https://127.0.0.1:44317/checkout')).rejects.toThrow()
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_ORIGIN', 'https://example.com')
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE', undefined)
      expect(nativeDirectTargetOrigin('https://example.com/checkout')).toBe('https://example.com')
      expect(await ownedNativeTargetScope('https://example.com/checkout')).toMatchObject({
        origin: 'https://example.com',
        direct: true,
        https: true,
      })
      vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_ORIGIN', 'https://example.com/path')
      await expect(ownedNativeTargetScope('https://example.com/checkout')).rejects.toThrow()
      await symlink(ca, path.join(dir, 'alias.pem'))
      await expect(readDirectNativeHttpsTrust(path.join(dir, 'alias.pem'))).rejects.toThrow()
    } finally {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  },
  30000,
)
