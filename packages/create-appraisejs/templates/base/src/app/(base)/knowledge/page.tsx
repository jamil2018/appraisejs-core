import { workspaceHistoryHref } from '@/lib/conversation/workspace-history'
import { ArrowRight, BookOpen } from 'lucide-react'
import Link from 'next/link'

import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { EntityCount, EntityHeader, EntitySearch, entityToolbarClass } from '@/components/data-state/entity-screen'
import { entityQuery } from '@/lib/entity-search'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { listProjectKnowledgeRequirements } from '@/services/coordinator/project-knowledge-service'

export const metadata = { title: 'Project knowledge' }

type KnowledgeResult = Awaited<ReturnType<typeof listProjectKnowledgeRequirements>>
type KnowledgeEntry = KnowledgeResult['entries'][number]

function requirementSummary(entry: KnowledgeEntry) {
  if (!entry.available) return 'Structure unavailable'
  return entry.requirementCount === 1 ? '1 requirement' : `${entry.requirementCount} requirements`
}

function RequirementRevision({
  entry,
  projectId,
  q,
  page,
}: {
  entry: KnowledgeEntry
  projectId: string
  q: string
  page: number
}) {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (page > 1) params.set('page', String(page))
  return (
    <li>
      <Link
        href={withProjectScope(`/knowledge/requirements/${encodeURIComponent(entry.id)}?${params}`, projectId)}
        className="app-focus flex min-w-0 items-start gap-3 px-3 py-2.5 transition-colors hover:bg-accent"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block break-words font-medium">{entry.journeyTitle}</span>
          <span className="block text-sm text-muted-foreground">{entry.objective}</span>
          <span className="block text-xs text-muted-foreground">
            Revision {entry.revision} · {requirementSummary(entry)}
            {' · '}
            {entry.createdAt.toLocaleString()}
          </span>
        </span>
        <Badge variant="outline">{entry.status}</Badge>
        <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  )
}

function KnowledgePages({ result, projectId, q }: { result: KnowledgeResult; projectId: string; q: string }) {
  function href(page: number) {
    const params = new URLSearchParams({ page: String(page) })
    if (q) params.set('q', q)
    return withProjectScope('/knowledge?' + params, projectId)
  }
  if (result.pages <= 1) return null
  return (
    <nav aria-label="Knowledge pages" className="flex items-center justify-between gap-3 text-sm">
      {result.page > 1 ? (
        <Link
          className="app-focus rounded-lg border border-border bg-card px-3 py-2 hover:bg-accent"
          href={href(result.page - 1)}
        >
          Previous
        </Link>
      ) : (
        <span />
      )}
      <span className="text-muted-foreground">
        Page {result.page} of {result.pages}
      </span>
      {result.page < result.pages ? (
        <Link
          className="app-focus rounded-lg border border-border bg-card px-3 py-2 hover:bg-accent"
          href={href(result.page + 1)}
        >
          Next
        </Link>
      ) : (
        <span />
      )}
    </nav>
  )
}

export default async function ProjectKnowledgePage({
  searchParams,
}: {
  searchParams?: Promise<{ project?: string; page?: string; q?: string }>
}) {
  const params = (await searchParams) ?? {}
  const project = await requireActiveProject(params.project)
  const requestedPage = Number(params.page)
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0 && Number.isSafeInteger(requestedPage * 40)
      ? requestedPage
      : 1
  const q = entityQuery(params.q)
  const result = await listProjectKnowledgeRequirements({ targetProjectId: project.id, page, q }).catch(() => null)
  const journeys = workspaceHistoryHref(project.id, { filter: 'journeys', query: '', page: 1 })
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader
        title="Project knowledge"
        context={project.displayName}
        description="Search the brief and primary analysis objectives of saved Journey revisions."
      >
        <Button nativeButton={false} render={<Link href={journeys} />}>
          Search Journeys
        </Button>
      </EntityHeader>
      <div className={entityToolbarClass}>
        <EntitySearch action="/knowledge" params={{ project: project.id }} query={q} label="Search objectives" />
        {result && <EntityCount count={result.total} singular="revision" />}
      </div>
      {!result ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load project knowledge</AlertTitle>
          <AlertDescription>Try refreshing this page.</AlertDescription>
        </Alert>
      ) : result.entries.length === 0 && result.total > 0 ? (
        <CollectionEmpty title="No more requirement revisions" icon={<BookOpen />}>
          <Button
            variant="outline"
            nativeButton={false}
            render={
              <Link
                href={withProjectScope(q ? '/knowledge?' + new URLSearchParams({ q }) : '/knowledge', project.id)}
              />
            }
          >
            Back to first page
          </Button>
        </CollectionEmpty>
      ) : result.entries.length === 0 ? (
        <CollectionEmpty
          title={q ? 'No matching requirements' : page > 1 ? 'No more requirement revisions' : 'No requirements yet'}
          description={q ? 'Try a phrase from a brief or its first analysis objective.' : undefined}
          icon={<BookOpen />}
        >
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href={q || page > 1 ? withProjectScope('/knowledge', project.id) : journeys} />}
          >
            {q ? 'Clear filters' : page > 1 ? 'Back to newest' : 'Search Journeys'}
          </Button>
        </CollectionEmpty>
      ) : (
        <section aria-label="Requirements">
          <ul className="divide-y divide-border rounded-xl border border-border bg-card/40">
            {result.entries.map(entry => (
              <RequirementRevision key={entry.id} entry={entry} projectId={project.id} q={q} page={page} />
            ))}
          </ul>
        </section>
      )}
      {result && <KnowledgePages result={result} projectId={project.id} q={q} />}
    </div>
  )
}
