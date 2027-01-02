'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { confirmDraftedTestsAction } from '@/actions/conversation/drafted-test-actions'
import { Button } from '@/components/ui/button'

type Props = {
  projectId: string
  conversationId: string
  messageId: string
  reviewHash: string
}

export function ChatSaveTestsButton(order: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  function save() {
    setError('')
    startTransition(async () => {
      const result = await confirmDraftedTestsAction(order).catch(() => ({
        success: false as const,
        error: 'Unable to confirm the save. Reload the chat to check.',
      }))
      if (!result.success) setError(result.error)
      router.refresh()
    })
  }
  return (
    <div className="space-y-2">
      <Button type="button" size="sm" onClick={save} disabled={pending}>
        {pending ? 'Saving…' : 'Save tests'}
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
