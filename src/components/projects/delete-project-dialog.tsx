'use client'

import { Trash2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { deleteTargetProjectAction } from '@/actions/target-project/target-project-actions'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toast } from '@/hooks/use-toast'

export default function DeleteProjectDialog({
  project,
  keepLocation = false,
}: {
  project: { id: string; displayName: string }
  keepLocation?: boolean
}) {
  const { replace, refresh } = useRouter()
  const [open, setOpen] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [isPending, startTransition] = useTransition()

  function removeProject() {
    startTransition(async () => {
      const response = await deleteTargetProjectAction({ targetProjectId: project.id })
      if (!response.success) {
        toast({ title: 'Project removal failed', description: response.message, variant: 'destructive' })
        return
      }
      setOpen(false)
      toast({ title: 'Project removed', description: `${project.displayName} and its associated data were deleted.` })
      if (keepLocation) refresh()
      else replace('/projects')
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        setOpen(nextOpen)
        setConfirmation('')
      }}
    >
      <DialogTrigger
        render={
          <Button
            aria-label={`Remove ${project.displayName}`}
            size="sm"
            className="min-h-9 px-2.5 hover:bg-danger-surface hover:text-danger"
            title="Remove project"
            variant="ghost"
          />
        }
      >
        <Trash2 aria-hidden="true" /> <span className="whitespace-nowrap">Remove</span>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {project.displayName}?</DialogTitle>
          <DialogDescription>
            This permanently deletes the project and all associated authored data, plans, runs, reports, logs, metrics,
            evidence, and supporting records. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`confirm-delete-${project.id}`}>
            Type <span className="font-semibold text-foreground">{project.displayName}</span> to confirm
          </Label>
          <Input
            id={`confirm-delete-${project.id}`}
            autoComplete="off"
            value={confirmation}
            onChange={event => setConfirmation(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending || confirmation !== project.displayName}
            onClick={removeProject}
          >
            {isPending ? 'Removing...' : 'Remove project'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
