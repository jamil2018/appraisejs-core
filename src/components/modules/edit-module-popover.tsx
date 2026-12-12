'use client'

import { useState, type ReactElement } from 'react'
import { useRouter } from 'next/navigation'
import { updateModuleAction } from '@/actions/modules/module-actions'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import ModuleForm from './module-form'
import { getModuleFormParentId, getModuleParentOptions } from './module-parent-helpers'
import type { ModuleTableRow } from './module-types'

type EditableModule = Pick<ModuleTableRow, 'id' | 'name' | 'parentId' | 'updatedAt'>

export function EditModulePopover({
  projectId,
  item,
  modules,
  trigger,
  onSaved,
  returnTo,
}: {
  projectId: string
  item: EditableModule
  modules: EditableModule[]
  trigger: ReactElement
  onSaved?: () => void
  returnTo?: string
}) {
  const router = useRouter()
  const [draft, setDraft] = useState(returnTo ? item : null)
  function close() {
    setDraft(null)
    if (returnTo) router.replace(returnTo)
  }
  return (
    <Popover open={!!draft} onOpenChange={open => (open ? setDraft(item) : close())}>
      <PopoverTrigger render={trigger} />
      {draft && (
        <PopoverContent
          align="start"
          sideOffset={6}
          aria-label="Edit module"
          className="w-80 max-w-[calc(100vw-2rem)] space-y-3 rounded-2xl"
        >
          <h3 className="text-sm font-semibold">Edit module</h3>
          <ModuleForm
            id={draft.id}
            expectedUpdatedAt={draft.updatedAt.toISOString()}
            defaultValues={{ name: draft.name, parentId: getModuleFormParentId(draft.parentId) }}
            parentOptions={getModuleParentOptions(modules, draft.id)}
            successTitle="Module updated"
            successMessage="Module updated successfully"
            onSubmitAction={(_, value, id, version) => updateModuleAction(projectId, value, id, version)}
            onCancel={close}
            onSaved={() => {
              close()
              onSaved?.()
              if (!returnTo) router.refresh()
            }}
          />
        </PopoverContent>
      )}
    </Popover>
  )
}
