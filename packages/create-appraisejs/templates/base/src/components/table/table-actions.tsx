'use client'

import React, { useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { MoreHorizontal, Pencil, Trash, Eye, CheckCircleIcon, XCircle } from 'lucide-react'
import { Button } from '../ui/button'
import Link from 'next/link'

import { ActionResponse } from '@/types/form/actionHandler'
import { toast } from '@/hooks/use-toast'
import DeletePrompt from '../user-prompt/delete-prompt'

/** Deleting a test, suite or module leaves the record of what already ran. */
export const KEEPS_PAST_RUNS = 'Past runs and their reports are kept.'

const TableActions = ({
  rowName,
  deleteSubject = 'item',
  deleteNote,
  modifyLink,
  resolveConflictsHandler,
  deleteHandler,
  viewLink,
  showCancelButton = false,
  cancelHandler,
  cancelButtonDisabled = false,
  deleteButtonDisabled = false,
  viewActionText = 'View',
  editActionText = 'Edit',
  deleteActionText = 'Delete',
  cancelActionText = 'Cancel',
  editActionIcon = <Pencil className="size-4" />,
  deleteActionIcon = <Trash className="size-4" />,
  viewActionIcon = <Eye className="size-4" />,
  cancelActionIcon = <XCircle className="size-4" />,
  children,
}: {
  rowName: string
  deleteSubject?: string
  /** What stays behind, shown before the person confirms. */
  deleteNote?: string
  modifyLink?: string
  deleteHandler: () => Promise<ActionResponse>
  resolveConflictsHandler?: () => Promise<ActionResponse>
  editActionText?: string
  deleteActionText?: string
  editActionIcon?: React.ReactNode
  deleteActionIcon?: React.ReactNode
  viewActionText?: string
  viewActionIcon?: React.ReactNode
  viewLink?: string
  showCancelButton?: boolean
  cancelHandler?: () => Promise<ActionResponse>
  cancelButtonDisabled?: boolean
  cancelActionText?: string
  cancelActionIcon?: React.ReactNode
  deleteButtonDisabled?: boolean
  children?: React.ReactNode
}) => {
  const [isCancelling, setIsCancelling] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)

  // Closes either way: the dialog's backdrop would cover the reason for a refusal.
  const handleDelete = async () => {
    const res = await deleteHandler()
    if (res.status === 200) toast({ title: 'Item(s) deleted successfully' })
    else
      toast({
        title: `Couldn’t delete “${rowName}”`,
        description: res.error || res.message,
        variant: 'destructive',
      })
  }

  return (
    <>
      <DeletePrompt
        dialogTitle="Delete Item"
        dialogDescription={[`You’re deleting this ${deleteSubject} from the project.`, deleteNote]
          .filter(Boolean)
          .join(' ')}
        confirmationText={`Delete “${rowName}”?`}
        deleteHandler={handleDelete}
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
      />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<Button variant="ghost" className="size-8 p-0" />}>
          <span className="sr-only">Actions for {rowName}</span>
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Actions</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {showCancelButton && (
              <DropdownMenuItem
                disabled={cancelButtonDisabled || isCancelling}
                onClick={async () => {
                  if (!cancelHandler) return
                  setIsCancelling(true)
                  try {
                    const res = await cancelHandler()
                    if (res.status === 200) {
                      toast({
                        title: 'Test run cancellation requested',
                        description: res.message || 'The test run is being cancelled.',
                      })
                    } else {
                      toast({
                        title: 'Error cancelling test run',
                        description: res.error || res.message,
                        variant: 'destructive',
                      })
                      setIsCancelling(false)
                    }
                  } catch (error) {
                    toast({
                      title: 'Error cancelling test run',
                      description: error instanceof Error ? error.message : 'An unexpected error occurred',
                      variant: 'destructive',
                    })
                    setIsCancelling(false)
                  }
                }}
              >
                <span className="flex items-center gap-2">
                  {cancelActionIcon} {cancelActionText}
                </span>
              </DropdownMenuItem>
            )}
            {viewLink && (
              <DropdownMenuItem render={<Link href={viewLink} />} nativeButton={false}>
                <span className="flex items-center gap-2">
                  {viewActionIcon} {viewActionText}
                </span>
              </DropdownMenuItem>
            )}
            {modifyLink && (
              <DropdownMenuItem render={<Link href={modifyLink} />} nativeButton={false}>
                <span className="flex items-center gap-2">
                  {editActionIcon} {editActionText}
                </span>
              </DropdownMenuItem>
            )}
            {children}

            <DropdownMenuItem
              className="text-danger data-[highlighted]:bg-danger-surface data-[highlighted]:ring-danger-border"
              disabled={deleteButtonDisabled}
              onClick={() => {
                setIsDeleteDialogOpen(true)
              }}
            >
              <span className="flex items-center gap-2">
                {deleteActionIcon} {deleteActionText}
              </span>
            </DropdownMenuItem>
            {resolveConflictsHandler && (
              <DropdownMenuItem
                onClick={() => {
                  void resolveConflictsHandler()
                }}
              >
                <span className="flex items-center gap-2">
                  <CheckCircleIcon className="size-4" /> Mark conflicts as resolved
                </span>
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

export default TableActions
