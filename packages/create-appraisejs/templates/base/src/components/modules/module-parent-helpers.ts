import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'

import type { ModuleParentOption, ModuleTableRow } from './module-types'

export function getModuleParentOptions(
  modules: Pick<ModuleTableRow, 'id' | 'name' | 'parentId'>[],
  excludedId?: string,
): ModuleParentOption[] {
  const excluded = new Set<string>()
  if (excludedId) {
    const children = new Map<string, string[]>()
    for (const { id, parentId } of modules) {
      if (!parentId) continue
      const siblings = children.get(parentId) ?? []
      siblings.push(id)
      children.set(parentId, siblings)
    }
    const pending = [excludedId]
    while (pending.length) {
      const id = pending.pop()!
      if (excluded.has(id)) continue
      excluded.add(id)
      for (const child of children.get(id) ?? []) pending.push(child)
    }
  }
  return modules
    .filter(module => !excluded.has(module.id))
    .map(module => ({
      id: module.id,
      name: module.name,
    }))
}

export function getModuleFormParentId(parentId: string | null | undefined) {
  return parentId ?? ROOT_MODULE_UUID
}
