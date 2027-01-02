'use client'

import DeleteProjectDialog from './delete-project-dialog'
import { Pencil, Server } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useId, useRef, useState, useTransition, type ReactElement } from 'react'

import {
  renameProjectMetadataFromSelectorAction,
  renameTargetProjectAction,
} from '@/actions/target-project/target-project-actions'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { withProjectScope } from '@/lib/project-scope'
import { toast } from '@/hooks/use-toast'

export default function EditProjectDialog({
  project,
  initiallyOpen = false,
  title = initiallyOpen ? 'Project settings' : 'Rename project',
  trigger,
  popover = false,
  selector = false,
  active,
  onSaved,
}: {
  project: {
    id: string
    displayName: string
    description?: string | null
    automationFramework?: 'PLAYWRIGHT' | 'SELENIUM' | null
  }
  initiallyOpen?: boolean
  title?: string
  trigger?: ReactElement
  popover?: boolean
  selector?: boolean
  active?: boolean
  onSaved?: () => void
}) {
  const fieldsId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const { refresh, replace } = useRouter()
  const [open, setOpen] = useState(initiallyOpen)
  const [name, setName] = useState(project.displayName)
  const [description, setDescription] = useState(project.description ?? '')
  const [isPending, startTransition] = useTransition()

  function setEditorOpen(nextOpen: boolean) {
    setOpen(nextOpen)
    if (nextOpen) {
      setName(project.displayName)
      setDescription(project.description ?? '')
    } else if (initiallyOpen) {
      replace('/projects?project=' + encodeURIComponent(project.id), { scroll: false })
    }
  }

  function save() {
    startTransition(async () => {
      const rename = selector ? renameProjectMetadataFromSelectorAction : renameTargetProjectAction
      const response = await rename({ targetProjectId: project.id, displayName: name, description })
      if (!response.success) {
        toast({ title: 'Project rename failed', description: response.message, variant: 'destructive' })
        return
      }
      setEditorOpen(false)
      onSaved?.()
      toast({ title: selector ? 'Project settings saved' : 'Project renamed' })
      refresh()
    })
  }

  const editTrigger = trigger ?? (
    <Button aria-label={`Rename ${project.displayName}`} variant="outline" size="icon" title="Rename project">
      <Pencil aria-hidden="true" />
    </Button>
  )
  const fields = (
    <>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`project-name-${fieldsId}`}>Display name</Label>
        <Input
          id={`project-name-${fieldsId}`}
          className={
            popover ? 'focus-visible:bg-card focus-visible:outline-none forced-colors:focus-visible:outline' : undefined
          }
          ref={nameInput}
          value={name}
          onChange={event => setName(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`project-description-${fieldsId}`}>Description (optional)</Label>
        <Textarea
          id={`project-description-${fieldsId}`}
          value={description}
          onChange={event => setDescription(event.target.value)}
          placeholder="What is this workspace used for?"
        />
      </div>
      {(initiallyOpen || popover) && (
        <dl className="space-y-1 text-sm">
          <dt className="font-medium">Automation framework</dt>
          <dd>
            {project.automationFramework === 'PLAYWRIGHT'
              ? 'Playwright'
              : project.automationFramework === 'SELENIUM'
                ? 'Selenium'
                : 'Legacy project configuration'}
          </dd>
          <dd className="text-xs text-muted-foreground">
            {project.automationFramework
              ? 'The framework is fixed for this project.'
              : 'This project predates framework selection. Its existing runs and tests keep their recorded setup.'}
          </dd>
        </dl>
      )}
      {(initiallyOpen || popover) && (
        <Link
          className="app-focus inline-flex w-fit items-center gap-2 rounded-md px-1 py-1 text-sm text-info underline"
          href={withProjectScope('/environments', project.id)}
        >
          <Server className="size-4" aria-hidden="true" /> Environments
        </Link>
      )}
      {selector && (
        <div className="border-t pt-1">
          <DeleteProjectDialog project={project} keepLocation={!active} />
        </div>
      )}
      <DialogFooter className={popover ? 'flex-row justify-end' : undefined}>
        <Button type="button" variant="outline" disabled={isPending} onClick={() => setEditorOpen(false)}>
          Cancel
        </Button>
        <Button disabled={isPending || !name.trim()} onClick={save}>
          {isPending ? 'Saving...' : 'Save changes'}
        </Button>
      </DialogFooter>
    </>
  )

  if (popover) {
    return (
      <Popover open={open} onOpenChange={setEditorOpen}>
        <PopoverTrigger render={editTrigger} />
        <PopoverContent
          side="right"
          align="start"
          initialFocus={nameInput}
          aria-label={title}
          onClick={event => event.stopPropagation()}
          onKeyDown={event => event.stopPropagation()}
          className="grid max-h-[calc(100dvh-2rem)] w-80 max-w-[calc(100vw-2rem)] gap-3 overflow-y-auto p-3"
        >
          <h2 className="text-sm font-semibold">{title}</h2>
          {fields}
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <Dialog open={open} onOpenChange={setEditorOpen}>
      <DialogTrigger render={editTrigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Only project metadata changes. The canonical target identity, project ID, and ownership history stay
            unchanged.
          </DialogDescription>
        </DialogHeader>
        {fields}
      </DialogContent>
    </Dialog>
  )
}
