import { afterEach, describe, expect, it, vi } from 'vitest'

const scheduler = vi.hoisted(() => ({ start: vi.fn(), wake: vi.fn(), providerRefresh: vi.fn(), workerQueue: vi.fn() }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  startManagedJourneyProviderRefresh: scheduler.providerRefresh,
}))

vi.mock('@/services/coordinator/app-managed-progression-service', () => ({
  registerAppManagedJourneyRuntimeWake: scheduler.wake,
  startAppManagedWorkerQueue: scheduler.workerQueue,
}))

vi.mock('@/services/repository-collaboration/scheduler-runtime', () => ({
  startCollaborationScheduler: scheduler.start,
}))

import { register } from '@/instrumentation'

afterEach(() => {
  vi.unstubAllEnvs()
  scheduler.start.mockReset()
  scheduler.wake.mockReset()
  scheduler.providerRefresh.mockReset()
  scheduler.workerQueue.mockReset()
})

describe('Next instrumentation', () => {
  it('does not import or start the Node scheduler outside the Node runtime', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge')

    await register()

    expect(scheduler.start).not.toHaveBeenCalled()
    expect(scheduler.wake).not.toHaveBeenCalled()
    expect(scheduler.providerRefresh).not.toHaveBeenCalled()
    expect(scheduler.workerQueue).not.toHaveBeenCalled()
  })

  it('starts the process-local scheduler only in the Node runtime', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')

    await register()

    expect(scheduler.start).toHaveBeenCalledTimes(1)
    expect(scheduler.wake).toHaveBeenCalledTimes(1)
    expect(scheduler.workerQueue).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(scheduler.providerRefresh).toHaveBeenCalledTimes(1))
  })

  it('skips starting provider refresh during a production build', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
    vi.stubEnv('NEXT_PHASE', 'phase-production-build')

    await register()

    expect(scheduler.providerRefresh).not.toHaveBeenCalled()
    expect(scheduler.workerQueue).not.toHaveBeenCalled()
  })
})
