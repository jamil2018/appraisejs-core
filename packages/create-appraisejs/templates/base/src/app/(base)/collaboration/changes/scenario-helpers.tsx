'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import type { HelperReview } from '@/services/github-setup/scenario-helper-review'
import { ScenarioHelperProposalJobs } from './scenario-helper-proposal-jobs'

export function ScenarioHelpers({
  helper,
  projectId,
  view,
}: {
  helper: HelperReview
  projectId: string
  view: 'staged' | 'working'
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState(false)
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState(helper.status === 'local')
  const [error, setError] = useState('')
  const active = useRef(false)
  const opener = useRef<HTMLButtonElement | null>(null)
  const unresolved = !saved && helper.status === 'unresolved'

  function show(event: React.MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget
    setPreview(false)
    setError('')
    setOpen(true)
  }

  async function confirm() {
    if (!preview || !unresolved || active.current) return
    active.current = true
    setPending(true)
    setError('')
    try {
      const response = await fetch(
        '/api/collaboration/scenario-helper-review?' + new URLSearchParams({ project: projectId }),
        {
          method: 'POST',
          signal: AbortSignal.timeout(20_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ view, revision: helper.revision, previewHash: helper.previewHash }),
        },
      )
      const result = await response.json()
      if (result.status === 'local') {
        setSaved(true)
        router.refresh()
      } else
        setError(
          result.status === 'stale'
            ? 'This proposal changed. Refresh Changes and preview again.'
            : 'Could not confirm the decision. Retry this exact preview.',
        )
    } catch {
      setError('Could not confirm the decision. Retry this exact preview.')
    } finally {
      active.current = false
      setPending(false)
    }
  }

  return (
    <section aria-label="Scenario helpers" className="space-y-2">
      <div className="rounded-lg border border-border/70 bg-muted/25 p-2">
        <Button
          variant="ghost"
          onClick={show}
          className="h-auto min-h-9 w-full justify-start whitespace-normal text-left"
        >
          Verify route and title
        </Button>
        <p className="px-2 text-xs text-muted-foreground">
          {saved ? 'Local decision saved' : 'Shared helper proposal'} · {helper.consumers.length} affected scenarios
        </p>
      </div>
      <details>
        <summary className="app-focus cursor-pointer text-sm">Helpers ({unresolved ? '1' : '0'} unresolved)</summary>
        <Button variant="ghost" onClick={show}>
          Review helper decision
        </Button>
      </details>
      <Sheet
        open={open}
        onOpenChange={value => {
          if (!active.current) setOpen(value)
        }}
      >
        <SheetContent
          side="right"
          className="max-h-dvh overflow-y-auto px-4 py-5 sm:px-6"
          finalFocus={() => opener.current}
        >
          <header className="space-y-2 pr-8">
            <SheetTitle>Verify route and title</SheetTitle>
            <p className="text-sm text-muted-foreground">
              {saved
                ? 'Kept in these scenarios for this review.'
                : 'Shared helper proposal · Independent review unavailable'}
            </p>
          </header>
          <section aria-label="Affected scenarios" className="space-y-2">
            <h3 className="font-medium">Affected scenarios ({helper.consumers.length})</h3>
            <p className="text-sm text-muted-foreground">
              Consumers in this exact approved export. Each scenario keeps its own typed route and title.
            </p>
            <ul className="divide-y rounded-lg border">
              {helper.consumers.map(({ id, title, input }) => (
                <li key={id} className="space-y-1 p-3 [overflow-wrap:anywhere]">
                  <p className="text-sm font-medium">{title}</p>
                  <p className="text-xs text-muted-foreground">
                    Route {input.route} · Title {input.title}
                  </p>
                </li>
              ))}
            </ul>
          </section>
          {preview && (
            <section aria-label="Recompiled changes" className="min-w-0 space-y-3">
              <h3 className="font-medium">Recompiled changes</h3>
              <p className="text-sm text-muted-foreground">
                The compiler groups the same approved assertions in each scenario. This saves a review decision.
                Approved code and exports stay as they are.
              </p>
              {helper.consumers.map(({ id, path, diff }) => (
                <article key={id} className="min-w-0 space-y-1 rounded-lg border p-2">
                  <h4 className="text-xs [overflow-wrap:anywhere]">{path}</h4>
                  <pre
                    tabIndex={0}
                    aria-label={'Diff for ' + path}
                    className="app-focus max-w-full overflow-x-auto rounded bg-muted/40 p-2 text-xs"
                  >
                    <code>
                      <span className="text-emerald-400">
                        + {diff.edits[0].line} {diff.edits[0].text}
                        {'\n'}
                      </span>
                      {diff.context.join('\n') + '\n'}
                      <span className="text-emerald-400">
                        + {diff.edits[1].line} {diff.edits[1].text}
                      </span>
                    </code>
                  </pre>
                </article>
              ))}
            </section>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <ScenarioHelperProposalJobs helper={helper} projectId={projectId} view={view} />
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Sharing requires independent review of this exact revision and its callers.
            </p>
            {unresolved && !preview && <Button onClick={() => setPreview(true)}>Preview keeping it local</Button>}
            {unresolved && preview && (
              <Button onClick={() => void confirm()} disabled={pending}>
                {pending ? 'Confirming…' : 'Keep in these scenarios'}
              </Button>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </section>
  )
}
