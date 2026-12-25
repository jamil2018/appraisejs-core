'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import type { ActionResponse } from '@/types/form/actionHandler'

export type CollaborationMutation = ReturnType<typeof useCollaborationMutation>

export function useCollaborationMutation() {
  const router = useRouter()
  const [message, setMessage] = useState<string>()
  const [pending, startTransition] = useTransition()
  const run = (operation: () => Promise<ActionResponse>, onSuccess?: (data: ActionResponse['data']) => void) => {
    startTransition(async () => {
      const response = await operation()
      setMessage(response.success ? 'Saved.' : (response.error ?? 'The operation failed.'))
      if (response.success) onSuccess?.(response.data)
      // A blocked preparation can still have persisted an operation.
      router.refresh()
    })
  }
  return { message, pending, run }
}

export function MutationMessage({ message }: { message?: string }) {
  return message ? (
    <p role="status" className="text-sm text-muted-foreground">
      {message}
    </p>
  ) : null
}
