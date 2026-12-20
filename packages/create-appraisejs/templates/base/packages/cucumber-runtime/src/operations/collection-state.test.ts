import { describe, expect, it, vi } from 'vitest'
import type { Locator } from 'playwright'

import { collectionMatchesState, waitForCollectionState } from './collection-state'

function collection(visibilities: boolean[]) {
  const members = visibilities.map(visible => ({ isVisible: vi.fn().mockResolvedValue(visible) }))
  const locator = {
    count: vi.fn().mockResolvedValue(visibilities.length),
    nth: vi.fn((index: number) => members[index]),
  } as unknown as Locator
  return { locator, members }
}

describe('collection state', () => {
  it('treats visible as any visible match and hidden as no visible matches', async () => {
    const mixed = collection([false, true])
    expect(await collectionMatchesState(mixed.locator, 'visible')).toBe(true)
    expect(await collectionMatchesState(mixed.locator, 'hidden')).toBe(false)
    expect(await collectionMatchesState(collection([false, false]).locator, 'hidden')).toBe(true)
    expect(await collectionMatchesState(collection([]).locator, 'hidden')).toBe(true)
    expect(await collectionMatchesState(collection([]).locator, 'visible')).toBe(false)
  })

  it('checks attached and detached across the whole locator', async () => {
    expect(await collectionMatchesState(collection([false, true]).locator, 'attached')).toBe(true)
    expect(await collectionMatchesState(collection([false, true]).locator, 'detached')).toBe(false)
    expect(await collectionMatchesState(collection([]).locator, 'detached')).toBe(true)
  })

  it('polls until every matching element has disappeared', async () => {
    const { locator, members } = collection([false, true])
    members[1]!.isVisible.mockResolvedValueOnce(true).mockResolvedValue(false)
    await expect(waitForCollectionState(locator, 'hidden', 500)).resolves.toBeUndefined()
    expect(members[1]!.isVisible).toHaveBeenCalledTimes(2)
  })
})
