import type { Prisma } from '@prisma/client'

import { readResourcesOutsideJourneys } from '@/services/coordinator/quality-journey-shared-resource-guard-service'

type Tx = Prisma.TransactionClient
export class UnfinishedDraft extends Error {}
const active = (targetProjectId: string) => ({ targetProjectId, archivedAt: null })

type ScopedModule = { id: string; name: string; parentId: string | null }
const sameName = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase()

function modulePath(module: ScopedModule, modules: ReadonlyMap<string, ScopedModule>): string | null {
  const path = [module.name]
  const visited = new Set([module.id])
  for (let id = module.parentId; id;) {
    const parent = modules.get(id)
    if (!parent || visited.has(id)) return null
    visited.add(id)
    path.unshift(parent.name)
    id = parent.parentId
  }
  return path.join(' / ')
}

async function activeModules(tx: Tx, targetProjectId: string) {
  return tx.module.findMany({
    where: active(targetProjectId),
    select: { id: true, name: true, parentId: true },
    orderBy: { id: 'asc' },
  })
}

export async function readChatModulePaths(tx: Tx, targetProjectId: string) {
  const modules = await activeModules(tx, targetProjectId)
  const byId = new Map(modules.map(row => [row.id, row]))
  return new Map(modules.map(row => [row.id, modulePath(row, byId)]))
}

async function resolveChatModule(tx: Tx, targetProjectId: string, name: string | undefined, suite: string) {
  const modules = await activeModules(tx, targetProjectId)
  const byId = new Map(modules.map(row => [row.id, row]))
  if (!name) {
    const existing = await legacySuiteModule(tx, targetProjectId, suite, byId)
    if (existing) return existing
  }
  const parts = (name ?? suite).split('/').map(part => part.trim())
  const requested = parts.join(' / ')
  if (parts.some(part => !part || sameName(part, 'Chat tests'))) throw new UnfinishedDraft('Choose a feature module.')
  const pathMatches = modules.filter(row => {
    const path = modulePath(row, byId)
    return path !== null && (sameName(path, requested) || (!requested.includes('/') && sameName(row.name, requested)))
  })
  if (pathMatches.length > 1) throw new UnfinishedDraft('That module name is ambiguous. Say its full module path.')
  if (pathMatches.length === 1) return { ...pathMatches[0]!, path: modulePath(pathMatches[0]!, byId)! }
  return newModuleDestination(parts, modules, byId)
}

async function legacySuiteModule(
  tx: Tx,
  targetProjectId: string,
  suite: string,
  byId: ReadonlyMap<string, ScopedModule>,
) {
  // Old saved tool calls without a module are still readable. Reuse the exact
  // unique suite's active module if possible, not an unrelated catch-all.

  const suites = await tx.testSuite.findMany({
    where: { ...active(targetProjectId), module: active(targetProjectId) },
    select: { name: true, moduleId: true },
  })
  const owners = [...new Set(suites.filter(row => sameName(row.name, suite)).map(row => row.moduleId))]
  if (owners.length > 1) throw new UnfinishedDraft('That suite exists in multiple modules. Say which module to use.')
  if (owners.length === 1) {
    const found = byId.get(owners[0]!)
    if (!found || !modulePath(found, byId)) throw new UnfinishedDraft('The suite’s module is no longer available.')
    return { ...found, path: modulePath(found, byId)! }
  }
}

function newModuleDestination(parts: string[], modules: ScopedModule[], byId: ReadonlyMap<string, ScopedModule>) {
  const leaf = parts.pop()!
  const ancestors = parts.join(' / ')
  const parents = ancestors
    ? modules.filter(row => {
        const path = modulePath(row, byId)
        return path !== null && sameName(path, ancestors)
      })
    : []
  if (ancestors && parents.length !== 1)
    throw new UnfinishedDraft('The selected parent module is missing or ambiguous.')
  return {
    id: null,
    name: leaf,
    parentId: parents[0]?.id ?? null,
    path: parents[0] ? modulePath(parents[0], byId) + ' / ' + leaf : leaf,
  }
}

async function resolveChatSuite(tx: Tx, targetProjectId: string, moduleId: string | null, name: string) {
  if (!moduleId) return { id: null, name, locked: false }
  const suites = await tx.testSuite.findMany({
    where: { ...active(targetProjectId), moduleId, module: active(targetProjectId) },
    orderBy: { id: 'asc' },
    select: { id: true, name: true },
  })
  const open = (await tx.qualityJourney.findFirst({ where: { targetProjectId }, select: { id: true } }))
    ? await readResourcesOutsideJourneys(tx, targetProjectId, 'TEST_SUITE')
    : undefined
  const exact = suites.filter(suite => sameName(suite.name, name))
  if (exact.length > 1) throw new UnfinishedDraft('That suite name is ambiguous within the selected module.')
  const found = exact[0]
  if (!found) return { id: null, name, locked: false }
  if (!open || open.has(found.id)) return { ...found, locked: false }
  return separateDraftSuite(suites, open, found.name)
}

// Never modify a locked suite or silently append to a second, ambiguous destination.
function separateDraftSuite(suites: { id: string; name: string }[], open: Set<string>, lockedName: string) {
  const candidate = lockedName + ' (Chat draft)'
  const matching = suites.filter(suite => sameName(suite.name, candidate))
  const found = matching[0]
  if (matching.length > 1 || (found && !open.has(found.id)))
    throw new UnfinishedDraft(
      'The selected suite has a locked or ambiguous draft group. Choose a different suite name.',
    )
  return { id: found?.id ?? null, name: found?.name ?? candidate, locked: true }
}

export async function resolveChatPlacement(tx: Tx, targetProjectId: string, group: { module?: string; suite: string }) {
  const owner = await resolveChatModule(tx, targetProjectId, group.module, group.suite)
  const suite = await resolveChatSuite(tx, targetProjectId, owner.id, group.suite)
  return { module: owner, suite }
}
export type ChatPlacement = Awaited<ReturnType<typeof resolveChatPlacement>>

/** Locator group names are unique across a project. Bind reuse to the exact module and editable group. */
export async function resolveChatControls(
  tx: Tx,
  targetProjectId: string,
  module: ChatPlacement['module'],
  names: string[],
) {
  if (!names.length) return null
  const base = 'Controls in Chat tests'
  const label = base + ' · ' + module.path
  const groups = await tx.locatorGroup.findMany({
    where: { targetProjectId, name: { in: [base, label, label + ' (editable)'] } },
    select: { id: true, name: true, moduleId: true, archivedAt: true },
  })
  const open = (await tx.qualityJourney.findFirst({ where: { targetProjectId }, select: { id: true } }))
    ? await readResourcesOutsideJourneys(tx, targetProjectId, 'LOCATOR_GROUP')
    : undefined
  const available = groups.filter(row => row.moduleId === module.id && !row.archivedAt && (!open || open.has(row.id)))
  if (available.length > 1) throw new UnfinishedDraft('The module’s Chat locator group is ambiguous.')
  const group = available[0]
  const name = group?.name ?? (groups.some(row => row.name === label) ? label + ' (editable)' : label)
  if (!group && groups.some(row => row.name === name))
    throw new UnfinishedDraft('The module’s Chat locator group is unavailable.')
  const controls = group
    ? await tx.locator.findMany({
        where: { ...active(targetProjectId), locatorGroupId: group.id, name: { in: names } },
        select: { id: true, name: true, value: true },
        orderBy: { id: 'asc' },
      })
    : []
  if (new Set(controls.map(row => row.name)).size !== controls.length)
    throw new UnfinishedDraft('More than one control matches a step in this module.')
  return { id: group?.id ?? null, name, controls }
}
