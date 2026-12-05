import { ArrowUpRight, Search } from 'lucide-react'
import Link from 'next/link'

import { CollectionEmpty, CollectionHeader } from '@/components/data-state/collection-layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { requireActiveProject } from '@/lib/active-project'
import {
  workspaceHistoryHref,
  workspaceHistoryLabel,
  workspaceHistoryQueryLimit,
} from '@/lib/conversation/workspace-history'
import { withProjectScope } from '@/lib/project-scope'
import { listWorkspaceHistory, workspaceHistoryPageSize } from '@/services/conversation/workspace-history'

export const metadata = { title: workspaceHistoryLabel }

const historyItem = {
  chat: { path: '/conversations', label: 'Chat' },
  journey: { path: '/quality-journeys', label: 'Journey' },
  draft: { path: '/quality-journeys/drafts', label: 'Journey draft' },
} as const

export default async function WorkspaceHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; q?: string; page?: string }>
}) {
  const params = await searchParams
  const project = await requireActiveProject(typeof params.project === 'string' ? params.project : undefined)
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, workspaceHistoryQueryLimit) : ''
  const requestedPage = Number(params.page)
  const page =
    Number.isSafeInteger(requestedPage) &&
    requestedPage > 1 &&
    Number.isSafeInteger(requestedPage * workspaceHistoryPageSize)
      ? requestedPage
      : 1
  const { items, hasMore } = await listWorkspaceHistory(project.id, query, page)
  const linkClass = 'app-focus rounded-md text-sm text-primary underline underline-offset-4'

  return (
    <section className="mx-auto max-w-3xl space-y-4">
      <CollectionHeader title={workspaceHistoryLabel} />
      <p className="text-sm text-muted-foreground">Search the full history of {project.displayName} by title.</p>
      <form action="/conversations/search" className="flex items-end gap-2" key={query}>
        <input type="hidden" name="project" value={project.id} />
        <label className="grid min-w-0 flex-1 gap-1 text-sm">
          Search titles
          <Input
            type="search"
            placeholder="Chat or Journey title"
            name="q"
            autoComplete="off"
            maxLength={workspaceHistoryQueryLimit}
            defaultValue={query}
          />
        </label>
        <Button type="submit">Search</Button>
      </form>
      {items.length ? (
        <ul className="divide-y divide-border rounded-xl border bg-card">
          {items.map(item => {
            const { path, label } = historyItem[item.kind]
            return (
              <li key={item.kind + ':' + item.id}>
                <Link
                  href={withProjectScope(path + '/' + encodeURIComponent(item.id), project.id)}
                  className="app-focus flex min-h-11 items-center gap-3 rounded-lg px-4 py-2 text-sm hover:bg-muted"
                >
                  <span className="min-w-0 flex-1 break-words">{item.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
                  <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            )
          })}
        </ul>
      ) : (
        <CollectionEmpty
          title={
            page > 1 ? 'No more history results' : query ? 'No matching chats or Journeys' : 'No chats or Journeys yet'
          }
          icon={<Search />}
        >
          {query && (
            <Link className={linkClass} href={workspaceHistoryHref(project.id)}>
              Clear filters
            </Link>
          )}
        </CollectionEmpty>
      )}
      {(page > 1 || hasMore) && (
        <nav aria-label="History pages" className="flex flex-wrap gap-4">
          {page > 1 && (
            <Link className={linkClass} href={workspaceHistoryHref(project.id, query, page - 1)}>
              Previous
            </Link>
          )}
          {hasMore && (
            <Link className={linkClass} href={workspaceHistoryHref(project.id, query, page + 1)}>
              Next
            </Link>
          )}
        </nav>
      )}
    </section>
  )
}
