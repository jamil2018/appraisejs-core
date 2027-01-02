'use client'

import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import { Route, Search, SquarePen } from 'lucide-react'
import Link from 'next/link'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { searchWorkspaceHistory } from '@/actions/conversation/search-workspace-history'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  historyFilters,
  workspaceHistoryLabel,
  workspaceHistoryQueryLimit,
  type HistorySearch,
} from '@/lib/conversation/workspace-history'
import { withProjectScope } from '@/lib/project-scope'

const filters = { all: 'All', chats: 'Chats', journeys: 'Journeys' }
const types = {
  chat: { label: 'Chat', Icon: SquarePen, path: '/conversations/' },
  journey: { label: 'Journey', Icon: Route, path: '/quality-journeys/' },
}

type Results = Awaited<ReturnType<typeof searchWorkspaceHistory>>

function HistoryResults({
  projectId,
  search,
  changePage,
  close,
}: {
  projectId: string
  search: HistorySearch
  changePage: (page: number) => void
  close: () => void
}) {
  const [result, setResult] = useState<Results>()
  const [attempt, retry] = useState(0)
  const { query, filter, page } = search
  useEffect(() => {
    let current = true
    const timer = window.setTimeout(
      async () => {
        const data = await searchWorkspaceHistory(projectId, { query, filter, page }).catch(() => null)
        if (current) setResult(data)
      },
      query ? 180 : 0,
    )
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [projectId, query, filter, page, attempt])

  if (result === undefined)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        Searching history…
      </p>
    )
  if (!result)
    return (
      <div className="flex items-center justify-between gap-2 p-3 text-sm" role="alert">
        Couldn’t load project history.
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setResult(undefined)
            retry(value => value + 1)
          }}
        >
          Retry
        </Button>
      </div>
    )
  const { items, hasMore, projectName } = result
  return (
    <>
      <p role="status" className="shrink-0 truncate px-2 text-xs text-muted-foreground">
        {projectName} · {filters[filter]} · Page {page}
        <span className="sr-only"> · {items.length} results on this page</span>
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
        {!items.length && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {query
              ? 'No matching chats or Journeys.'
              : page > 1
                ? 'No more results.'
                : filter === 'all'
                  ? 'No chats or Journeys yet.'
                  : 'Nothing here yet.'}
          </p>
        )}
        {items.map(item => {
          const { Icon, path, label } = types[item.kind]
          return (
            <Link
              key={item.kind + item.id}
              href={withProjectScope(path + encodeURIComponent(item.id), projectId)}
              prefetch={false}
              onNavigate={close}
              className="app-focus flex min-h-11 items-center gap-2 rounded-xl px-2 py-2 text-sm hover:bg-muted focus-visible:bg-muted"
            >
              {item.provider ? (
                <ProviderIcon provider={item.provider} label />
              ) : (
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="line-clamp-2 min-w-0 flex-1 break-words">{item.title}</span>
              <span className="text-xs text-muted-foreground">{label}</span>
            </Link>
          )
        })}
      </div>
      {(page > 1 || hasMore) && (
        <div className="flex shrink-0 justify-between gap-2 border-t pt-2">
          <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => changePage(page - 1)}>
            Newer
          </Button>
          <Button size="sm" variant="ghost" disabled={!hasMore} onClick={() => changePage(page + 1)}>
            Older
          </Button>
        </div>
      )}
    </>
  )
}

export function WorkspaceHistorySearch({
  projectId,
  className,
  children,
  onNavigate,
  bookmark,
}: {
  projectId: string
  className?: string
  children?: ReactNode
  onNavigate?: () => void
  bookmark?: HistorySearch
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const empty: HistorySearch = { filter: 'all', query: '', page: 1 }
  const [search, setSearch] = useState<HistorySearch>(bookmark ?? empty)
  const [open, setOpen] = useState(Boolean(bookmark))
  function toggle(next: boolean) {
    if (next) setSearch(empty)
    else if (bookmark) {
      const url = new URL(window.location.href)
      if (url.searchParams.has('history')) {
        for (const name of ['history', 'q', 'page']) url.searchParams.delete(name)
        window.history.replaceState(null, '', url)
      }
    }
    setOpen(next)
  }
  return (
    <Dialog open={open} onOpenChange={toggle}>
      {!bookmark && (
        <DialogTrigger
          ref={trigger}
          aria-label={workspaceHistoryLabel}
          title={workspaceHistoryLabel}
          className={className}
        >
          {children ?? <Search className="size-4" aria-hidden />}
        </DialogTrigger>
      )}
      <DialogContent
        initialFocus={input}
        finalFocus={bookmark ? undefined : trigger}
        className="flex h-[min(36rem,calc(100dvh-2rem))] max-w-xl flex-col gap-3 overflow-hidden p-3 sm:p-4"
      >
        <DialogTitle className="shrink-0 px-1 pr-9 text-base">{workspaceHistoryLabel}</DialogTitle>
        <DialogDescription className="sr-only">
          Search titles and messages in this project, including older chats and Journeys.
        </DialogDescription>
        <Input
          ref={input}
          role="searchbox"
          aria-label="Search titles and messages"
          placeholder="Search titles and messages"
          maxLength={workspaceHistoryQueryLimit}
          value={search.query}
          onChange={event => setSearch({ ...search, page: 1, query: event.target.value })}
          className="h-10 shrink-0 text-base"
        />
        <div role="group" aria-label="Filter history" className="flex shrink-0 flex-wrap gap-0.5">
          {historyFilters.map(filter => (
            <button
              type="button"
              key={filter}
              aria-pressed={filter === search.filter}
              onClick={() => setSearch({ ...search, filter, page: 1 })}
              className="app-focus min-h-10 flex-1 rounded-lg px-1 text-xs text-muted-foreground hover:bg-muted aria-pressed:bg-accent aria-pressed:text-foreground sm:min-h-8 sm:text-sm"
            >
              {filters[filter]}
            </button>
          ))}
        </div>
        {open && (
          <HistoryResults
            key={JSON.stringify([projectId, search])}
            projectId={projectId}
            search={search}
            changePage={page => {
              setSearch({ ...search, page })
              input.current?.focus()
            }}
            close={() => {
              setOpen(false)
              onNavigate?.()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
