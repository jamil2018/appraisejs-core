'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { startSavedTestRunAction } from '@/actions/conversation/saved-test-run-actions'
import { Button } from '@/components/ui/button'

export function ChatSavedRunButton({
  label,
  ...order
}: {
  label: string
  projectId: string
  conversationId: string
  messageId: string
  reviewHash: string
}) {
  const { refresh } = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')

  function run() {
    setError('')
    startTransition(async () => {
      const result = await startSavedTestRunAction(order).catch(() => ({
        success: false as const,
        error: 'Appraise could not confirm the start. Reload this chat to check before you try again.',
      }))
      if (!result.success) setError(result.error)
      refresh()
    })
  }

  return (
    <div className="space-y-2">
      <Button type="button" size="sm" disabled={pending} onClick={run}>
        {pending ? 'Starting…' : label}
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
