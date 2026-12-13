import { expect, it, vi } from 'vitest'
import { createNativeModelCatalog } from './native-model-catalog'

const models = [{ value: 'example', label: 'Example' }]

it('reuses only successful nonempty results while the verified account and executable match', async () => {
  const cache = createNativeModelCatalog()
  const discover = vi.fn(async () => models)
  vi.useFakeTimers()
  try {
    await cache.read('A', '1', discover)
    await cache.read('A', '1', discover)
    expect(discover).toHaveBeenCalledOnce()
    await cache.read('B', '1', discover)
    await cache.read('B', '2', discover)
    vi.advanceTimersByTime(300_000)
    await cache.read('B', '2', discover)
    expect(discover).toHaveBeenCalledTimes(4)
  } finally {
    vi.useRealTimers()
  }
})

it('drops in-flight results after invalidation and retries failures and empty catalogs', async () => {
  const cache = createNativeModelCatalog()
  const read = (discover: () => Promise<typeof models>) => cache.read('A', '1', discover)
  const pending = read(async () => models)
  cache.clear()
  await expect(pending).resolves.toBeUndefined()
  await expect(
    read(async () => {
      throw new Error('offline')
    }),
  ).rejects.toThrow('offline')
  await expect(read(async () => [])).resolves.toEqual([])
  await expect(read(async () => models)).resolves.toEqual(models)
})

it('serves still-valid models during one background refresh, never after expiry or invalidation', async () => {
  vi.useFakeTimers()
  try {
    const cache = createNativeModelCatalog()
    const pending = Promise.withResolvers<typeof models>()
    const discover = vi.fn(async (background: boolean) => (background ? pending.promise : models))
    await cache.read('A', '1', discover)
    vi.advanceTimersByTime(245_000)
    expect(await cache.read('A', '1', discover)).toEqual(models)
    expect(await cache.read('A', '1', discover)).toEqual(models)
    expect(discover.mock.calls).toEqual([[false], [true]])
    vi.advanceTimersByTime(60_000)
    const late = cache.read('A', '1', discover)
    cache.clear()
    pending.resolve(models)
    expect(await late).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})
