import { expect, it } from 'vitest'
import { readNativeVariableDiagnostic } from './native-variable-diagnostic'
it('accepts exact bounded synthetic values and redacted typed receipts, not raw regular values or injected fields', () => {
  expect(readNativeVariableDiagnostic('{"type":"synthetic","value":"Sample Name"}')).toEqual({
    type: 'synthetic',
    value: 'Sample Name',
  })
  expect(readNativeVariableDiagnostic('{"type":"sensitive","value":"[REDACTED]"}')).toEqual({
    type: 'sensitive',
    value: '[REDACTED]',
  })
  for (const invalid of [
    { type: 'string', value: 'raw DOM' },
    { type: 'sensitive', value: 'sensitive-value' },
    { type: 'synthetic', value: 'a\nb' },
    { type: 'synthetic', value: 'a'.repeat(501) },
    { type: 'popup', value: '[REDACTED]', extra: 'raw' },
  ])
    expect(readNativeVariableDiagnostic(JSON.stringify(invalid))).toBeNull()
  expect(readNativeVariableDiagnostic(null)).toBeNull()
})
