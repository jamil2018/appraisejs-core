import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import {
  readPreparedSavedLocators,
  savedLocatorResourceHash,
  verifyCurrentPreparedSavedLocators,
} from './saved-locator-snapshot'

const saved = {
  id: 'receipt-id',
  name: 'Receipt',
  value: 'css=#receipt',
  locatorGroupId: 'checkout',
  updatedAt: '2026-12-02T04:00:00.000Z',
  targetProjectId: 'checkout-project',
}
const requirements = [{ locatorId: saved.id }]
const manifest = (savedLocators = [saved]) => JSON.stringify({ locatorRequirements: requirements, savedLocators })
const resources = [{ id: 'locator:' + saved.id, contentHash: savedLocatorResourceHash(saved) }]

it('rejects duplicate, alias-colliding, missing and foreign bindings without resolving by name', () => {
  expect(readPreparedSavedLocators(saved.targetProjectId, manifest(), resources)).toEqual([saved])
  for (const snapshots of [
    [{ ...saved, id: saved.name }],
    [saved, saved],
    [saved, { ...saved, id: 'secondary', name: saved.id }],
    [{ ...saved, targetProjectId: 'foreign' }],
  ])
    expect(() => readPreparedSavedLocators(saved.targetProjectId, manifest(snapshots))).toThrow(
      /missing, ambiguous|project/,
    )
  expect(() => readPreparedSavedLocators(saved.targetProjectId, manifest(), [])).toThrow(/reviewed resource scope/)
})

it('rejects missing and stale current revisions even if the selector was restored', async () => {
  const findMany = vi.fn(async (_query: unknown) => [{ ...saved, updatedAt: new Date(saved.updatedAt) }])
  const db = { locator: { findMany } } as unknown as Prisma.TransactionClient
  await expect(verifyCurrentPreparedSavedLocators(db, saved.targetProjectId, manifest(), resources)).resolves.toEqual([
    saved,
  ])
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: { in: [saved.id] }, archivedAt: null, targetProjectId: saved.targetProjectId },
    }),
  )
  findMany.mockResolvedValueOnce([{ ...saved, updatedAt: new Date(Date.parse(saved.updatedAt) + 1) }])
  await expect(verifyCurrentPreparedSavedLocators(db, saved.targetProjectId, manifest(), resources)).rejects.toThrow(
    /changed since preparation/,
  )
  findMany.mockResolvedValueOnce([])
  await expect(verifyCurrentPreparedSavedLocators(db, saved.targetProjectId, manifest(), resources)).rejects.toThrow(
    /missing, archived/,
  )
})
