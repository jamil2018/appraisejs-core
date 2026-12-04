import { ArrowRight } from 'lucide-react'
import Link from 'next/link'

import PageHeader from '@/components/typography/page-header'
import { Badge } from '@/components/ui/badge'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { listProjectKnowledgeRequirements } from '@/services/coordinator/project-knowledge-service'

export const metadata = { title: 'Project knowledge | AppraiseJS' }

type KnowledgeResult = Awaited<ReturnType<typeof listProjectKnowledgeRequirements>>
type KnowledgeEntry = KnowledgeResult['entries'][number]

function RequirementRevision({ entry, projectId }: { entry: KnowledgeEntry; projectId: string }) {
  return (
    <li>
      <Link
        href={withProjectScope(`/knowledge/requirements/${encodeURIComponent(entry.id)}`, projectId)}
        className="app-focus flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:border-info-border hover:bg-accent"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block break-words font-medium">{entry.journeyTitle}</span>
          <span className="block text-sm text-muted-foreground">{entry.objective}</span>
          <span className="block text-xs text-muted-foreground">
            Revision {entry.revision} ·{' '}
            {entry.available ? `${entry.requirementCount} requirements` : 'Structure unavailable'}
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

function KnowledgePages({ result, projectId }: { result: KnowledgeResult; projectId: string }) {
  if (result.pages <= 1) return null
  return (
    <nav aria-label="Knowledge pages" className="flex items-center justify-between gap-3 text-sm">
      {result.page > 1 ? (
        <Link
          className="app-focus rounded-lg px-3 py-2 text-selection hover:underline"
          href={withProjectScope(`/knowledge?page=${result.page - 1}`, projectId)}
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
          className="app-focus rounded-lg px-3 py-2 text-selection hover:underline"
          href={withProjectScope(`/knowledge?page=${result.page + 1}`, projectId)}
        >
          Next
        </Link>
      ) : (
        <span />
      )}
    </nav>
  )
}

function RequirementsCollection({ result, projectId }: { result: KnowledgeResult; projectId: string }) {
  if (!result.entries.length) {
    return (
      <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
        No requirements have been generated for this project yet.
      </p>
    )
  }
  return (
    <ul className="space-y-2">
      {result.entries.map(entry => (
        <RequirementRevision key={entry.id} entry={entry} projectId={projectId} />
      ))}
    </ul>
  )
}

function KnowledgeView({
  result,
  projectId,
  projectName,
}: {
  result: KnowledgeResult
  projectId: string
  projectName: string
}) {
  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <PageHeader>Project knowledge</PageHeader>
        <p className="text-sm text-muted-foreground">Requirements captured across {projectName} Journeys.</p>
      </header>
      <section aria-labelledby="knowledge-requirements-heading" className="space-y-3">
        <div className="flex items-baseline gap-2">
          <h2 id="knowledge-requirements-heading" className="text-base font-semibold">
            Requirements
          </h2>
          <span className="text-sm text-muted-foreground">{result.total}</span>
        </div>
        <RequirementsCollection result={result} projectId={projectId} />
        <KnowledgePages result={result} projectId={projectId} />
      </section>
    </div>
  )
}

export default async function ProjectKnowledgePage({
  searchParams,
}: {
  searchParams?: Promise<{ project?: string; page?: string }>
}) {
  const query = (await searchParams) ?? {}
  const project = await requireActiveProject(query.project)
  const requestedPage = query.page ? Number(query.page) : 1
  const result = await listProjectKnowledgeRequirements({ targetProjectId: project.id, page: requestedPage })
  return <KnowledgeView result={result} projectId={project.id} projectName={project.displayName} />
}
