// Allow intake on Linux CI while keeping every background provider dispatch local and inert.
export async function inspectManagedCodexPrerequisites() {
  return { state: 'candidate' as const, usableForDispatch: false }
}
export async function listManagedCodexModels() {
  return []
}
export function observeManagedAnalysisCleanup() {
  return { state: 'UNKNOWN' as const, privateRootCleanupVerified: false }
}
export function classifyManagedAnalysisFailure() {
  return 'Disposable provider is offline.'
}
export async function runManagedAnalysis(): Promise<never> {
  throw new Error('Disposable provider is offline.')
}
