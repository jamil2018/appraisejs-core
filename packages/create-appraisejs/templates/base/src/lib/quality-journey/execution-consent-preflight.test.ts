import { expect, it } from 'vitest'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { qualityJourneyContractVersion } from './contracts'
import { hashQualityJourneyExecutionValue, qualityJourneyExecutionConsentScopeSchema } from './execution-contracts'

const scope = {
  schemaVersion: qualityJourneyContractVersion,
  checkpoint: 'initial',
  targetProjectId: 'project',
  targetFingerprint: 'fixture',
  environmentSnapshotHash: 'sha256:' + '1'.repeat(64),
  executionInputsHash: 'sha256:' + '2'.repeat(64),
  preparedRuntimeCapsuleIds: ['prepared'],
  actions: ['READ_ONLY_EXECUTION'],
  resourceHashes: {},
}

it.each(['playwright', 'selenium'] as const)('binds typed preflight to the %s consent hash', nativeTarget => {
  const original = { ...scope, nativeTarget }
  const parsed = qualityJourneyExecutionConsentScopeSchema.parse(original)
  expect(canonicalContractJson(parsed)).toBe(canonicalContractJson(original))
  const typed = qualityJourneyExecutionConsentScopeSchema.parse({ ...original, nativePreflight: 'typed-v1' })
  expect(hashQualityJourneyExecutionValue(typed)).not.toBe(hashQualityJourneyExecutionValue(parsed))
  expect(typed.nativePreflight).toBe('typed-v1')
})

it('preserves historical unmarked scope and rejects unsupported or unbound preflight modes', () => {
  expect(qualityJourneyExecutionConsentScopeSchema.parse(scope)).toEqual(scope)
  for (const overrides of [
    { nativePreflight: 'typed-v1' },
    { nativeTarget: 'playwright', nativePreflight: 'typed-v2' },
    { nativeTarget: 'cucumber', nativePreflight: 'typed-v1' },
    { nativeTarget: 'selenium', nativePreflight: null },
  ]) {
    expect(qualityJourneyExecutionConsentScopeSchema.safeParse({ ...scope, ...overrides }).success).toBe(false)
  }
})
