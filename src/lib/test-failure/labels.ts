import type { FailureKind } from './sort-failure'

export const failureLabels: Record<FailureKind, string> = {
  BUG: 'Likely a bug',
  CHANGED_PAGE: 'Page probably changed',
  FLAKY: 'Likely flaky',
  ENVIRONMENT: 'Environment problem',
  PERMISSION: 'Permission needed',
  UNCLEAR: 'Cause unclear',
}
