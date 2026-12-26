'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { BookOpen, RefreshCw } from 'lucide-react'

import { readProjectMemoryAction } from '@/actions/project-memory/read'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { MemoryFact } from '@/services/project-memory/types'

type MemoryResult = { facts: MemoryFact[]; limited: boolean } | { error: string }

function safeSourceHref(href: string) {
  return href.startsWith('/') && !href.startsWith('//') && !href.includes('\\') ? href : undefined
}

function FactCard({ fact }: { fact: MemoryFact }) {
  const href = safeSourceHref(fact.href)
  return (
    <li
      className="rounded-xl border border-border/70 bg-muted/30 p-3 text-sm"
      data-memory-id={fact.id}
      data-memory-kind={fact.kind}
      data-memory-state={fact.state}
      data-memory-freshness={fact.freshness}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{fact.feature}</span>
        <span aria-hidden="true">·</span>
        <span>{fact.kind}</span>
        <span aria-hidden="true">·</span>
        <span>{fact.state}</span>
        <span aria-hidden="true">·</span>
        <span>{fact.freshness}</span>
        {fact.environment && (
          <>
            <span aria-hidden="true">·</span>
            <span>{fact.environment}</span>
          </>
        )}
        {fact.needsReview && <span className="rounded-md border border-border px-1.5 py-0.5">Reverify</span>}
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-foreground">{fact.statement}</p>
      <p className="mt-2 break-words text-xs text-muted-foreground">
        {href ? (
          <Link prefetch={false} className="app-focus underline underline-offset-2 hover:text-foreground" href={href}>
            {fact.source}
          </Link>
        ) : (
          <span>{fact.source}</span>
        )}
        {' · '}
        {fact.revision}
        {' · '}
        <time dateTime={fact.recordedAt}>{fact.recordedAt.slice(0, 16).replace('T', ' ')} UTC</time>
      </p>
    </li>
  )
}

export function ProjectMemoryPanel({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState(false)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<MemoryResult>()
  const requestId = useRef(0)

  async function load() {
    const id = ++requestId.current
    setLoading(true)
    setResult(undefined)
    try {
      const next = await readProjectMemoryAction(projectId)
      if (id === requestId.current) setResult(next)
    } catch {
      if (id === requestId.current) setResult({ error: 'Could not load project memory.' })
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      setHistory(false)
      void load()
    } else {
      requestId.current++
    }
  }

  const facts = result && 'facts' in result ? result.facts : []
  const current = facts.filter(fact => fact.state !== 'Superseded')
  const superseded = facts.filter(fact => fact.state === 'Superseded')

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Button type="button" variant="outline" size="sm" onClick={() => handleOpenChange(true)}>
        <BookOpen aria-hidden="true" />
        Project memory
      </Button>
      <DialogContent className="max-h-[min(85dvh,48rem)] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Project memory</DialogTitle>
          <DialogDescription>
            Check the source before using a claim. Observations describe what happened. Only approved criteria define
            success in a Journey.
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end">
          <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw aria-hidden="true" />
            Refresh
          </Button>
        </div>
        {loading && (
          <p className="text-sm text-muted-foreground" role="status">
            Loading project memory…
          </p>
        )}
        {!loading && result && 'error' in result && (
          <p className="text-sm text-destructive" role="alert">
            {result.error}
          </p>
        )}
        {!loading && result && 'facts' in result && (
          <>
            {result.limited && (
              <p className="text-xs text-muted-foreground">Showing a bounded selection of project memory.</p>
            )}
            {current.length === 0 && <p className="text-sm text-muted-foreground">No matching project memory</p>}
            {current.length > 0 && (
              <ul className="space-y-2" aria-label="Current project memory">
                {current.map(fact => (
                  <FactCard key={fact.id} fact={fact} />
                ))}
              </ul>
            )}
            {superseded.length > 0 && (
              <section className="space-y-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={history}
                  onClick={() => setHistory(value => !value)}
                >
                  {history ? 'Hide history' : 'Show history'} ({superseded.length})
                </Button>
                {history && (
                  <ul className="space-y-2" aria-label="Project memory history">
                    {superseded.map(fact => (
                      <FactCard key={fact.id} fact={fact} />
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
