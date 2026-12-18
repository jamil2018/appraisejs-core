import { expect, it, vi } from 'vitest'

import type { ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'

import { createManagedJourneyProviderCache } from './app-managed-journey-provider-cache'

const scope = { targetProjectId: 'project-a', returnTo: '/quality-journeys/new?project=project-a' }
const ready = { ready: true, state: 'ready', reason: null, actionLabel: null } as const
const signedOut = { ready: false, state: 'sign_in', reason: 'Sign in first.', actionLabel: 'Sign in' } as const
const models = [{ value: 'model-one', label: 'Model One' }]
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

it('shares startup warming across scopes and publishes each provider as it finishes', async () => {
  const cursor = Promise.withResolvers<typeof models>()
  const probe = vi.fn(async (provider: ManagedWorkerProvider) => (provider === 'CLAUDE_CODE' ? signedOut : ready))
  const fetchModels = vi.fn(async (provider: ManagedWorkerProvider) =>
    provider === 'CURSOR' ? cursor.promise : models,
  )
  const cache = createManagedJourneyProviderCache({ probe, fetchModels })
  cache.warm()
  expect(cache.read(scope)).toEqual({ readiness: {}, availableModels: {}, refreshing: true })

  await flush()
  const first = cache.read(scope)
  expect(first.availableModels).toEqual({ CHATGPT: models, CODEX: models })
  expect(first.readiness.CHATGPT?.settingsHref).toContain('/collaboration/ai-providers?provider=chatgpt')
  expect(first.readiness.CURSOR?.ready).toBe(true)
  expect(first.refreshing).toBe(true)
  expect(fetchModels).toHaveBeenCalledTimes(3)
  expect(probe).toHaveBeenCalledTimes(4)

  cursor.resolve(models)
  await flush()
  const second = cache.read({ targetProjectId: 'project-b' })
  expect(second.availableModels).toEqual({ CHATGPT: models, CODEX: models, CURSOR: models })
  expect(second.readiness.CLAUDE_CODE?.settingsHref).toBe(
    '/settings/agent-setup?provider=CLAUDE_CODE&project=project-b',
  )
  expect(first.readiness.CLAUDE_CODE?.settingsHref).toContain('returnTo=')
  expect(second.refreshing).toBe(false)
  expect(probe).toHaveBeenCalledTimes(4)
  expect(fetchModels).toHaveBeenCalledTimes(3)
})

it('refreshes connections more often than catalogs, keeping warm values visible', async () => {
  let now = 1
  const probe = vi.fn(async () => ready)
  const fetchModels = vi.fn(async () => models)
  const cache = createManagedJourneyProviderCache({ probe, fetchModels, now: () => now })
  cache.warm()
  await flush()
  now += 119_999
  cache.warm()
  expect(cache.read(scope).refreshing).toBe(false)
  expect(probe).toHaveBeenCalledTimes(4)

  now += 1
  cache.warm()
  expect(cache.read(scope)).toMatchObject({ availableModels: { CURSOR: models }, refreshing: true })
  await flush()
  expect(probe).toHaveBeenCalledTimes(8)
  expect(fetchModels).toHaveBeenCalledTimes(4)

  now += 180_000
  cache.warm()
  await flush()
  expect(fetchModels).toHaveBeenCalledTimes(8)
})

it('discards a catalog from before a sign-out and warms new account options on sign-in', async () => {
  const previousCatalog = Promise.withResolvers<typeof models>()
  const probe = vi.fn(async (provider: ManagedWorkerProvider) => (provider === 'CURSOR' ? ready : signedOut))
  const fetchModels = vi.fn().mockReturnValueOnce(previousCatalog.promise).mockResolvedValueOnce([])
  const cache = createManagedJourneyProviderCache({ probe, fetchModels })
  cache.warm()
  await flush()

  cache.invalidate('CURSOR')
  cache.observe('CURSOR', signedOut)
  previousCatalog.resolve(models)
  await flush()
  expect(cache.read(scope)).toMatchObject({ readiness: { CURSOR: { ready: false } }, availableModels: {} })

  cache.observe('CURSOR', ready)
  await flush()
  expect(cache.read(scope)).toMatchObject({ readiness: { CURSOR: { ready: true } }, availableModels: { CURSOR: [] } })
  expect(fetchModels).toHaveBeenCalledTimes(2)
})

it('backs off after a failed catalog refresh and clears stale options when disconnection is observed', async () => {
  let now = 1
  const probe = vi.fn(async (provider: ManagedWorkerProvider) => (provider === 'CURSOR' ? ready : signedOut))
  const fetchModels = vi.fn().mockResolvedValueOnce(models).mockRejectedValueOnce(new Error('CLI busy'))
  const cache = createManagedJourneyProviderCache({ probe, fetchModels, now: () => now })
  cache.warm()
  await flush()
  now += 300_000
  cache.warm()
  await flush()
  expect(cache.read(scope)).toMatchObject({ availableModels: { CURSOR: models }, refreshing: false })
  expect(fetchModels).toHaveBeenCalledTimes(2)

  probe.mockResolvedValue(signedOut)
  now += 120_000
  cache.warm()
  await flush()
  expect(cache.read(scope)).toMatchObject({ readiness: { CURSOR: { ready: false } }, availableModels: {} })
  expect(fetchModels).toHaveBeenCalledTimes(2)
})

it('shares startup work with active Chat and keeps the chat refresh independent of Codex', async () => {
  let now = 1
  const probe = vi.fn<(provider: ManagedWorkerProvider) => Promise<typeof ready>>(async () => ready)
  const fetchModels = vi.fn(async () => models)
  const cache = createManagedJourneyProviderCache({ probe, fetchModels, now: () => now })
  cache.warm()
  expect(await cache.warmChat()).toBe(true)
  await flush()
  expect(probe).toHaveBeenCalledTimes(4)
  now += 60_000
  await cache.warmChat()
  await flush()
  expect(probe.mock.calls.slice(4).map(([provider]) => provider)).toEqual(['CHATGPT', 'CURSOR'])
  expect(fetchModels).toHaveBeenCalledTimes(4)
})

it('only reuses a recent signed-out observation for the initial Connect control', async () => {
  let now = 0
  const cache = createManagedJourneyProviderCache({
    probe: async () => ({ ...signedOut, connectionStatus: { state: 'disconnected' } }),
    fetchModels: async () => [],
    now: () => now,
  })
  cache.warm()
  await flush()
  expect(cache.recentDisconnected('CLAUDE_CODE')).toEqual({ state: 'disconnected' })
  cache.invalidate('CLAUDE_CODE')
  expect(cache.recentDisconnected('CLAUDE_CODE')).toBeUndefined()
  now = 30000
  expect(cache.recentDisconnected('CURSOR')).toBeUndefined()
  cache.observe('CURSOR', { ...signedOut, connectionStatus: { state: 'authorizing' } })
  expect(cache.recentDisconnected('CURSOR')).toBeUndefined()
  cache.observe('CURSOR', { ...ready, connectionStatus: { state: 'connected' } })
  expect(cache.recentDisconnected('CURSOR')).toBeUndefined()
})
