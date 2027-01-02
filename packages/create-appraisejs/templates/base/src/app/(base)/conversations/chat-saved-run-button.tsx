'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { prepareNativeSavedTestRunAction, startSavedTestRunAction } from '@/actions/conversation/saved-test-run-actions'
import { Button } from '@/components/ui/button'

export function ChatSavedRunButton({
  label,
  nativeReview,
  ...order
}: {
  label: string
  nativeReview?: boolean
  projectId: string
  conversationId: string
  messageId: string
  reviewHash: string
}) {
  const { refresh } = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const [allowChanges, setAllowChanges] = useState(false)
  const [prepared, setPrepared] = useState<{
    artifactHash: string
    engine: string
    targetReview?: { hash: string; baseUrl: string; changesData: boolean }
    executableHash: string
    files: { path: string; source: string }[]
  } | null>(null)

  function prepare() {
    setError('')
    setAllowChanges(false)
    startTransition(async () => {
      const result = await prepareNativeSavedTestRunAction(order).catch(() => ({
        success: false as const,
        error: 'Source review could not be prepared. Reload and try again.',
      }))
      if (result.success) setPrepared(result.data)
      else {
        setPrepared(null)
        setError(result.error)
      }
    })
  }

  function run() {
    setError('')
    startTransition(async () => {
      const result = await startSavedTestRunAction({
        ...order,
        ...(prepared
          ? {
              artifactHash: prepared.artifactHash,
              ...(prepared.targetReview
                ? { independentTargetHash: prepared.targetReview.hash, approveDataChanges: allowChanges }
                : {}),
            }
          : {}),
      }).catch(() => ({
        success: false as const,
        error: 'Appraise could not confirm the start. Reload this chat to check before you try again.',
      }))
      if (!result.success) setError(result.error)
      setPrepared(null)
      setAllowChanges(false)
      refresh()
    })
  }

  return (
    <div className="space-y-2">
      {nativeReview && prepared && (
        <section aria-label="Reviewed native source" className="space-y-2">
          <p className="font-medium">Native {prepared.engine} source</p>
          {prepared.targetReview && <p>Reviewed target: {prepared.targetReview.baseUrl}</p>}
          {prepared.targetReview?.changesData && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={allowChanges} onChange={e => setAllowChanges(e.target.checked)} />
              Allow these reviewed tests to change data on this target
            </label>
          )}
          <p className="break-all text-xs text-muted-foreground">{prepared.executableHash}</p>
          {prepared.files.map(file => (
            <details key={file.path} className="rounded-md border p-2">
              <summary className="cursor-pointer">{file.path}</summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre text-xs">{file.source}</pre>
            </details>
          ))}
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setPrepared(null)}>
            Review again
          </Button>
        </section>
      )}
      <Button
        type="button"
        size="sm"
        disabled={pending || !!(prepared?.targetReview?.changesData && !allowChanges)}
        onClick={nativeReview && !prepared ? prepare : run}
      >
        {pending
          ? 'Working…'
          : nativeReview
            ? prepared
              ? 'Start reviewed native run'
              : 'Review native source'
            : label}
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
