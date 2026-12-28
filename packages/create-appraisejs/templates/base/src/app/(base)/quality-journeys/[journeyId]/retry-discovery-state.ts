// A reserved retry must finish its separate discovery step before the runner can start.
export function retryDiscoveryState(status?: string) {
  if (!status) return
  if (status === 'READY') return 'retryPermission'
  if (status === 'RUNNING') return 'retryChecking'
  return status === 'PAUSED' ? 'retryStopped' : 'retryUnknown'
}

export const retryBadges = {
  retryPermission: 'Permission needed',
  retryChecking: 'Checking pages',
  retryStopped: 'Discovery stopped',
  retryUnknown: 'Discovery outcome unknown',
}
