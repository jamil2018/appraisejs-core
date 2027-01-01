import type { Prisma } from '@prisma/client'
type Tx = Prisma.TransactionClient
export type ScopedModule = { id: string; name: string; parentId: string | null }

export function modulePath(module: ScopedModule, modules: ReadonlyMap<string, ScopedModule>): string | null {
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

export async function activeModules(tx: Tx, targetProjectId: string) {
  return tx.module.findMany({
    where: { targetProjectId, archivedAt: null },
    select: { id: true, name: true, parentId: true },
    orderBy: { id: 'asc' },
  })
}

export async function readModulePaths(tx: Tx, targetProjectId: string) {
  const modules = await activeModules(tx, targetProjectId)
  const byId = new Map(modules.map(row => [row.id, row]))
  return new Map(modules.map(row => [row.id, modulePath(row, byId)]))
}
