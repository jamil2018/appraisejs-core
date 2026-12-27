'use client'

import { Download } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { withProjectScope } from '@/lib/project-scope'

/** Fetch first: a link would replace the chat with an error page if the tests changed since this reply. */
export function ChatExportDownload({ projectId, review }: { projectId: string; review: string }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function download() {
    setPending(true)
    setError('')
    try {
      const response = await fetch(withProjectScope(`/api/authoring/playwright-export?review=${review}`, projectId))
      if (!response.ok) {
        setError(
          response.status === 409
            ? 'Your tests changed after this reply. Ask to export them again.'
            : 'The download didn’t work. Try again, or use Export & CI.',
        )
        return
      }
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = 'appraise-playwright-project.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch {
      setError('The download didn’t work. Check that AppraiseJS is running, then try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="mt-2 space-y-2">
      <Button type="button" size="sm" disabled={pending} onClick={download}>
        <Download aria-hidden="true" className="size-4" />
        {pending ? 'Preparing download…' : 'Download tests'}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
