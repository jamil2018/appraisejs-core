import { expect, it } from 'vitest'
import { designOutcome, retryableCheck } from './journey-design-outcomes'

it('treats missing expected behavior as suspect only with adequate evidence', () => {
  for (const reason of ['TARGET_NOT_FOUND', 'SIGNAL_NOT_FOUND', 'FIELD_NOT_ACTIONABLE']) {
    expect(designOutcome(reason, 'UNRESOLVED', true)).toBe('regression')
    expect(designOutcome(reason, 'UNRESOLVED', false)).toBe('technical')
  }
  expect(designOutcome('STORED_CLAIM_DIFFERS', 'MISMATCH', true)).toBe('regression')
  expect(designOutcome('UNAPPROVED_REQUEST', 'UNRESOLVED', true)).toBe('access')
  expect(designOutcome('BINDING_CHANGED', 'UNRESOLVED', true)).toBe('review')
})
it('retries transient failures without replaying uncertain actions or policy denials', () => {
  for (const kind of ['activate', 'type', 'inspect', 'search'] as const) {
    expect(retryableCheck({ kind }, 'RESOURCE_UNAVAILABLE', false)).toBe(true)
    expect(retryableCheck({ kind }, 'UNAPPROVED_REQUEST', false)).toBe(false)
    expect(retryableCheck({ kind }, 'SIGNAL_NOT_FOUND', true)).toBe(false)
  }
  expect(retryableCheck({ kind: 'activate' }, 'STALE_TARGET', true)).toBe(true)
  expect(retryableCheck({ kind: 'type' }, 'STALE_FIELD', true)).toBe(true)
  expect(retryableCheck({ kind: 'activate' }, 'REQUEST_FAILED', true)).toBe(false)
  expect(retryableCheck({ kind: 'type' }, 'INCOMPLETE_STATE', true)).toBe(false)
})
