import type { DesignProbe } from '@/lib/quality-journey/designer'

// A failed observation is evidence about a check, never a request for intent.
// Keep policy denials distinct from transient browser failures.
const restricted = new Set([
  'ACTION_PERMISSION_REQUIRED',
  'ROUTE_NOT_APPROVED',
  'SEARCH_NOT_APPROVED',
  'PROTECTED_DESTINATION',
  'SIGN_IN_REQUIRED',
  'UNAPPROVED_SUBMISSION',
  'UNAPPROVED_REQUEST',
  'OPAQUE_REQUEST_BLOCKED',
  'UNAPPROVED_CONNECTION',
  'REDIRECT_BLOCKED',
  'UNSUPPORTED_FORM',
  'UNEXPECTED_WINDOW',
  'UNEXPECTED_NAVIGATION',
  'PUBLIC_EXAMPLE_REQUIRED',
])
const deviation = new Set([
  'TARGET_NOT_FOUND',
  'FIELD_NOT_FOUND',
  'FIELD_MOVED',
  'REGION_MISMATCH',
  'FIELD_NO_LONGER_USABLE',
  'SIGNAL_NOT_FOUND',
  'EMPTY_MESSAGE_CHANGED',
  'UNRELATED_MATCHES',
  'DETAIL_TARGET_MISMATCH',
  'DETAIL_UNCONFIRMED',
  'TRANSITION_UNCONFIRMED',
  'FIELD_VALUE_UNCONFIRMED',
  'SUBMIT_NOT_ACTIONABLE',
  'FIELD_NOT_ACTIONABLE',
  'TARGET_NOT_ACTIONABLE',
])
export function designOutcome(
  reason: string,
  status: string | undefined,
  complete: boolean,
): 'technical' | 'regression' | 'review' | 'access' {
  if (reason === 'BINDING_CHANGED') return 'review'
  if (restricted.has(reason)) return 'access'
  if (status === 'MISMATCH' || reason === 'STORED_CLAIM_DIFFERS' || (complete && deviation.has(reason)))
    return 'regression'
  return 'technical'
}

export const retryableInspectionReasons = new Set([
  'RESOURCE_UNAVAILABLE',
  'DOCUMENT_UNAVAILABLE',
  'BROWSER_UNAVAILABLE',
  'CAPTURE_UNAVAILABLE',
  'PARTIAL_RENDER',
  'INCOMPLETE_STATE',
  'REQUEST_FAILED',
  'UNSTABLE_PAGE',
  'LOCATOR_UNAVAILABLE',
])

export function retryableCheck(probe: Pick<DesignProbe, 'kind'>, reason: string, interacted: boolean) {
  // The isolated DOM reader returns stale before firing the input/click. A
  // thrown operation with unknown effects never comes through this branch.
  if (reason === 'STALE_FIELD' || reason === 'STALE_TARGET') return true
  if (!retryableInspectionReasons.has(reason) && !['STALE_LINK', 'STALE_SUBMISSION'].includes(reason)) return false
  return !interacted || ['inspect', 'search', 'empty', 'detail', 'blank', 'fill'].includes(probe.kind)
}
