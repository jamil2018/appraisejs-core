export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  if (process.env.NEXT_PHASE !== 'phase-production-build') {
    void import('./services/coordinator/app-managed-journey-provider-cache')
      .then(({ startManagedJourneyProviderRefresh }) => startManagedJourneyProviderRefresh())
      .catch(() => undefined) // A route can retry warming on demand.
  }

  if (process.env.NEXT_PHASE !== 'phase-production-build') {
    void import('./services/test-run/orphaned-run-recovery-service')
      .then(({ recoverOrphanedCapsuleRuns }) => recoverOrphanedCapsuleRuns())
      .catch(error => console.error('[OrphanedRunRecovery] Startup sweep failed:', error))
  }

  const { startCollaborationScheduler } = await import('./services/repository-collaboration/scheduler-runtime')
  startCollaborationScheduler()
  const { registerAppManagedJourneyRuntimeWake, startAppManagedWorkerQueue } =
    await import('./services/coordinator/app-managed-progression-service')
  registerAppManagedJourneyRuntimeWake()
  if (process.env.NEXT_PHASE !== 'phase-production-build') startAppManagedWorkerQueue()
}
