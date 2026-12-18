import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { utcTimestamp } from '@/lib/wire-timestamp'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { ServiceError } from '@/services/shared/errors'
import { hashQualityJourneyExecutionValue } from './execution-contracts'

const savedLocatorSnapshotSchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    value: z.string().min(1),
    locatorGroupId: z.string().nullable(),
    updatedAt: utcTimestamp,
    targetProjectId: z.string().min(1),
  })
  .strict()
export type FrozenSavedLocator = z.infer<typeof savedLocatorSnapshotSchema>
export const savedLocatorInventorySchema = z.array(savedLocatorSnapshotSchema).min(1).max(512)

const refuse = (message: string): never => {
  throw new ServiceError(message, 'CONFLICT', 409)
}

export const savedLocatorResourceHash = (locator: FrozenSavedLocator) =>
  hashQualityJourneyExecutionValue({
    id: locator.id,
    value: locator.value,
    // Preserve the existing Discovery resource hash. The sealed snapshot itself binds the ISO revision.
    updatedAt: new Date(locator.updatedAt),
    targetProjectId: locator.targetProjectId,
  })

export function assertSavedLocatorInventory(
  projectId: string,
  snapshots: FrozenSavedLocator[],
  references: string[],
  resources?: ReadonlyArray<{ id: string; contentHash: string }>,
) {
  const ids = new Set(snapshots.map(row => row.id))
  if (
    ids.size !== snapshots.length ||
    references.some(id => !ids.has(id)) ||
    snapshots.some(row => row.targetProjectId !== projectId || (row.name !== row.id && ids.has(row.name)))
  )
    refuse('Saved locator bindings are missing, ambiguous or outside the approved project.')
  if (resources) {
    const reviewed = resources.filter(resource => resource.id.startsWith('locator:'))
    if (
      reviewed.length !== snapshots.length ||
      snapshots.some(
        row =>
          reviewed.filter(
            resource => resource.id === 'locator:' + row.id && resource.contentHash === savedLocatorResourceHash(row),
          ).length !== 1,
      )
    )
      refuse('Saved locator bindings differ from the reviewed resource scope.')
  }
}

export async function captureSavedLocatorInventory(
  db: Prisma.TransactionClient,
  projectId: string,
  ids: Iterable<string>,
) {
  const expected = [...new Set(ids)].sort()
  const rows = await db.locator.findMany({
    where: { id: { in: expected }, targetProjectId: projectId, archivedAt: null },
    select: { id: true, name: true, value: true, locatorGroupId: true, updatedAt: true, targetProjectId: true },
  })
  if (rows.length !== expected.length) refuse('A reviewed saved locator is missing, archived or outside this project.')
  return rows
    .map(row => savedLocatorSnapshotSchema.parse({ ...row, updatedAt: row.updatedAt.toISOString() }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

export function readPreparedSavedLocators(
  targetProjectId: string,
  manifestJson: string,
  resources?: ReadonlyArray<{ id: string; contentHash: string }>,
) {
  const parsed = z
    .object({
      savedLocators: savedLocatorInventorySchema.optional(),
      locatorRequirements: z.array(z.object({ locatorId: z.string().optional() })).optional(),
    })
    .parse(JSON.parse(manifestJson))
  if (!parsed.savedLocators) return
  assertSavedLocatorInventory(
    targetProjectId,
    parsed.savedLocators,
    (parsed.locatorRequirements ?? []).flatMap(requirement => (requirement.locatorId ? [requirement.locatorId] : [])),
    resources,
  )
  return parsed.savedLocators
}

export async function verifyCurrentPreparedSavedLocators(
  db: Prisma.TransactionClient,
  targetProjectId: string,
  manifestJson: string,
  resources?: ReadonlyArray<{ id: string; contentHash: string }>,
) {
  const approved = readPreparedSavedLocators(targetProjectId, manifestJson, resources)
  if (!approved) return
  const current = await captureSavedLocatorInventory(
    db,
    targetProjectId,
    approved.map(row => row.id),
  )
  if (canonicalContractJson(current) !== canonicalContractJson(approved))
    refuse('A saved locator changed since preparation. Prepare and review the check again.')
  return approved
}
