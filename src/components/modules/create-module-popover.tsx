'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition, type ReactElement } from 'react'
import { createModuleAction } from '@/actions/modules/module-actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { toast } from '@/hooks/use-toast'

export function CreateModulePopover({
  projectId,
  parent,
  trigger,
  onCreated,
  initialName = '',
  returnTo,
}: {
  projectId: string
  parent?: { id: string; label: string }
  trigger: ReactElement
  onCreated?: (id: string) => void
  initialName?: string
  returnTo?: string
}) {
  const router = useRouter()
  const id = useId()
  const [open, setOpen] = useState(Boolean(returnTo))
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const title = parent ? 'New submodule' : 'New module'

  function close() {
    setOpen(false)
    if (returnTo) router.replace(returnTo)
  }

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (pending) return
        setError('')
        if (next) setOpen(true)
        else close()
      }}
    >
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="start"
        sideOffset={6}
        aria-label={title}
        className="w-80 max-w-[calc(100vw-2rem)] space-y-3 rounded-2xl"
      >
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {parent && <p className="break-words text-xs text-muted-foreground">Under {parent.label}</p>}
        </div>
        <form
          className="grid gap-3"
          onSubmit={event => {
            event.preventDefault()
            event.stopPropagation()
            if (pending) return
            const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
            if (!name) return setError('Enter a module name.')
            setError('')
            startTransition(async () => {
              const result = await createModuleAction(projectId, {
                name,
                parentId: parent?.id ?? ROOT_MODULE_UUID,
              }).catch(() => null)
              if (!result?.success) {
                setError(
                  result?.error ??
                    result?.message ??
                    'Could not confirm the save. Check the module list before retrying.',
                )
                return
              }
              close()
              toast({ title: parent ? 'Submodule created' : 'Module created' })
              if (
                result.data &&
                typeof result.data === 'object' &&
                'id' in result.data &&
                typeof result.data.id === 'string'
              )
                onCreated?.(result.data.id)
              if (!returnTo) router.refresh()
            })
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={id}>Name</Label>
            <Input
              id={id}
              name="name"
              defaultValue={initialName}
              required
              readOnly={pending}
              aria-invalid={!!error}
              onChange={() => setError('')}
            />
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
