'use client'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog'
import { Button } from '../ui/button'
import { AlertCircle, Trash, X } from 'lucide-react'
import { useRef, useState } from 'react'

export type DeletePromptProps = {
  isDisabled?: boolean
  dialogTitle: string
  dialogDescription: string
  confirmationText: string
  deleteHandler: () => Promise<boolean | void>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  triggerLabel?: string
  confirmLabel?: string
  cancelLabel?: string
}

export default function DeletePrompt({
  isDisabled,
  dialogTitle,
  dialogDescription,
  confirmationText,
  deleteHandler,
  open,
  onOpenChange,
  triggerLabel = 'Delete item',
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
}: DeletePromptProps) {
  const cancel = useRef<HTMLButtonElement>(null)
  const [internalOpen, setInternalOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  const isControlled = open !== undefined
  const isOpen = isControlled ? open : internalOpen

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isControlled) {
      setInternalOpen(nextOpen)
    }

    onOpenChange?.(nextOpen)
  }

  const handleDelete = async () => {
    setIsDeleting(true)

    try {
      const shouldClose = (await deleteHandler()) !== false

      if (shouldClose) {
        handleOpenChange(false)
      }
    } catch {
      // Keep the dialog open so the caller can surface an error state.
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      {!isControlled && (
        <DialogTrigger
          disabled={isDisabled}
          render={
            <Button variant="outline" size="icon" aria-label={triggerLabel}>
              <Trash className="size-4" aria-hidden="true" />
              <span className="sr-only">{triggerLabel}</span>
            </Button>
          }
        />
      )}
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere]"
        initialFocus={cancel}
      >
        <DialogHeader>
          <DialogTitle className="flex items-end gap-2">
            <AlertCircle className="size-5" aria-hidden="true" />
            {dialogTitle}
          </DialogTitle>
          <DialogDescription>{dialogDescription}</DialogDescription>
        </DialogHeader>
        <div className="mb-4 flex flex-col gap-2">
          <p className="text-md">{confirmationText}</p>
        </div>
        <DialogFooter>
          <Button
            variant="destructive"

            onClick={handleDelete}
            disabled={isDeleting}
          >
            <span className="text-danger-foreground flex items-center gap-2">
              <Trash className="size-4" aria-hidden="true" />
              {isDeleting ? 'Deleting...' : confirmLabel}
            </span>
          </Button>
          <Button
            type="button"
            ref={cancel}
            variant="secondary"

            onClick={() => handleOpenChange(false)}
            disabled={isDeleting}
          >
            <X className="size-4" aria-hidden="true" />
            {cancelLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
