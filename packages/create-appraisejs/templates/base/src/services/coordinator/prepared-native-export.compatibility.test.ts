import { expect, it } from 'vitest'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { checkedPreparedNativeCompatibility } from './prepared-native-export'

const hash = 'sha256:' + '3'.repeat(64)
const unqualified = {
  kind: 'PREPARED_RUNTIME_CAPSULE',
  sourceScenarioRevisionId: 'rev',
  sourceScenarioContentHash: hash,
  steps: [
    {
      stepId: 'unqualified.operation',
      definition: { id: 'unqualified.operation', version: '1', definitionHash: hash },
      operation: {
        id: 'unqualified.operation',
        version: '1',
        handler: { id: 'unqualified.operation', version: '1', contentHash: hash },
      },
      parameters: [],
      testData: [],
      locatorRequirements: [],
    },
  ],
}
it('marks only an intact unqualified managed operation, after verifying manifest hash', () => {
  const json = JSON.stringify(unqualified)
  expect(() =>
    checkedPreparedNativeCompatibility(json, hashCanonical(unqualified)).requireCompatibility(),
  ).toThrowError(
    expect.objectContaining({
      details: { protocol: 'PREPARED_NATIVE_COMPATIBILITY_V1', reason: 'UNQUALIFIED_OPERATION' },
    }),
  )
  for (const [bytes, digest] of [
    [json, 'sha256:' + '0'.repeat(64)],
    ['{bad', hashCanonical(unqualified)],
    [
      JSON.stringify({ ...unqualified, steps: [{ invalid: true }] }),
      hashCanonical({ ...unqualified, steps: [{ invalid: true }] }),
    ],
  ]) {
    try {
      checkedPreparedNativeCompatibility(bytes, digest).requireCompatibility()
    } catch (error) {
      expect(error).not.toMatchObject({ details: { protocol: 'PREPARED_NATIVE_COMPATIBILITY_V1' } })
      continue
    }
    throw new Error('Expected the corrupt manifest to be refused.')
  }
})
