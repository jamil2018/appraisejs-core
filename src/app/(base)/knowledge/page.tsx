import { evidenceHref } from './memory-map'
import { evidenceLabels, evidenceState, newestEvidence } from '@/lib/quality-journey/understanding-evidence'
import { MemoryGraph } from './memory-graph'
import { BookOpen, ArrowUpRight, List, Network } from 'lucide-react'
import Link from 'next/link'

import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { EntityCount, EntityHeader, EntitySearch, entityToolbarClass } from '@/components/data-state/entity-screen'
import { entityQuery } from '@/lib/entity-search'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { listProjectKnowledge } from '@/services/coordinator/project-knowledge-service'

export const metadata = { title: 'Understandings' }

type KnowledgeResult = Awaited<ReturnType<typeof listProjectKnowledge>>
function KnowledgePages({
  result,
  projectId,
  q,
  list,
}: {
  result: KnowledgeResult
  projectId: string
  q: string
  list: boolean
}) {
  function href(page: number) {
    const params = new URLSearchParams({ page: String(page) })
    if (q) params.set('q', q)
    if (list) params.set('display', 'list')
    return withProjectScope('/knowledge?' + params, projectId)
  }
  if (result.pages <= 1) return null
  return (
    <nav aria-label="Understandings pages" className="flex items-center justify-between gap-3 text-sm">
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
  searchParams?: Promise<{ project?: string; page?: string; q?: string; display?: string }>
}) {
  const params = (await searchParams) ?? {}
  const project = await requireActiveProject(params.project)
  const requestedPage = Number(params.page)
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0 && Number.isSafeInteger(requestedPage * 40)
      ? requestedPage
      : 1
  const q = entityQuery(params.q)
  const list = params.display === 'list'
  const result = await listProjectKnowledge({ targetProjectId: project.id, page, q }).catch(() => null)
  const filters = new URLSearchParams()
  if (list) filters.set('display', 'list')
  if (q) filters.set('q', q)
  const reset = new URLSearchParams(filters)
  if (!result?.total) reset.delete('q')
  if (page > 1) filters.set('page', String(page))
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader title="Understandings">
        <nav aria-label="View" className="flex gap-1 rounded-xl border border-border bg-card p-1">
          {(['Graph', 'List'] as const).map(label => {
            const Icon = label === 'Graph' ? Network : List
            const selected = (label === 'List') === list
            const query = new URLSearchParams(filters)
            if (label === 'List') query.set('display', 'list')
            else query.delete('display')
            return (
              <Link
                key={label}
                aria-current={selected ? 'page' : undefined}
                href={withProjectScope('/knowledge?' + query, project.id)}
                className="app-focus flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
              >
                <Icon className="size-4" />
                {label}
              </Link>
            )
          })}
        </nav>
      </EntityHeader>
      <div className={entityToolbarClass}>
        <EntitySearch
          action="/knowledge"
          params={{ project: project.id, display: list ? 'list' : undefined }}
          query={q}
          label="Search facts and behaviors"
        />
        {result && <EntityCount count={result.total} singular="item" />}
      </div>
      {!result ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load understandings</AlertTitle>
          <AlertDescription>Try refreshing this page.</AlertDescription>
        </Alert>
      ) : !result.entries.length ? (
        <CollectionEmpty
          title={result.total ? 'No more items' : q ? 'No matching understandings' : 'No understandings yet'}
          description={
            !q && !result.total ? 'Approved behaviors and browser observations will appear here.' : undefined
          }
          icon={<BookOpen />}
        >
          {(q || result.total > 0) && (
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={withProjectScope('/knowledge?' + reset, project.id)} />}
            >
              {result.total ? 'Back to first page' : 'Clear search'}
            </Button>
          )}
        </CollectionEmpty>
      ) : !list ? (
        <MemoryGraph
          key={JSON.stringify([project.id, q, page])}
          projectId={project.id}
          projectName={project.displayName}
          entries={result.entries}
          filters={filters.toString()}
        />
      ) : (
        (
          [
            'defect',
            'validation',
            'environment',
            'data',
            'intermittent',
            'regression',
            'inconclusive',
            'blocked',
            'unconfirmed',
            'verified',
            'behavior',
            'fact',
          ] as const
        ).map(kind => {
          const items = result.entries.filter(item => evidenceState(item) === kind)
          if (!items.length) return null
          return (
            <section key={kind} aria-labelledby={kind} className="space-y-2">
              <h2 id={kind} className="font-semibold">
                {evidenceLabels[kind]}
              </h2>
              <ul className="divide-y divide-border rounded-xl border border-border bg-card/40">
                {items.map(({ statement, route, sources, runs, needsReview }) => (
                  <li
                    key={JSON.stringify([route, statement, sources.map(source => [source.id, source.anchor])])}
                    className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-5"
                  >
                    <p className="wrap-anywhere min-w-0 flex-1 text-sm leading-6">
                      {[
                        ...new Set(
                          sources.flatMap(source => source.features?.map(feature => feature.path.join(' / ')) ?? []),
                        ),
                      ].map(path => (
                        <span key={path} className="block text-xs text-muted-foreground">
                          {path}
                        </span>
                      ))}
                      {route && <code className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs">{route}</code>}
                      {needsReview && <span className="mr-2 text-amber-600 dark:text-amber-400">Needs review</span>}
                      {statement}
                      {newestEvidence(runs)[0]?.investigation ? (
                        <span className="block text-xs text-muted-foreground">
                          {newestEvidence(runs)[0].investigation?.summary}
                        </span>
                      ) : (
                        newestEvidence(runs)[0]?.designWarning && (
                          <span className="block text-xs text-muted-foreground">
                            Discovery couldn’t find the expected result.
                          </span>
                        )
                      )}
                    </p>
                    <div className="flex flex-wrap gap-2 sm:max-w-48 sm:justify-end">
                      {newestEvidence(runs).map(
                        run =>
                          run.investigation && (
                            <Link
                              key={JSON.stringify([run.investigation.reportId, run.scenarioIds])}
                              className="app-focus inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:underline"
                              href={
                                withProjectScope(
                                  '/quality-journeys/' +
                                    encodeURIComponent(run.investigation.journeyId) +
                                    (run.investigation.scenarioId
                                      ? '?investigationScenario=' + encodeURIComponent(run.investigation.scenarioId)
                                      : ''),
                                  project.id,
                                ) + '#investigation'
                              }
                            >
                              Investigation
                              <ArrowUpRight aria-hidden className="size-3" />
                            </Link>
                          ),
                      )}
                      {newestEvidence(runs).map(run => (
                        <Link
                          key={evidenceHref(run, project.id)}
                          href={evidenceHref(run, project.id)}
                          className="app-focus inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:underline"
                        >
                          {evidenceLabels[run.state ?? 'verified']} ·{' '}
                          {run.completedAt.toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                          <ArrowUpRight aria-hidden className="size-3" />
                        </Link>
                      ))}
                      {sources.map(({ id, revision, anchor, originalStatement, investigation, journeyId }, index) => {
                        const source = investigation ? 'Investigation' : kind === 'fact' ? 'Discovery' : 'Requirement'
                        const citation = investigation?.citations
                          .map(number => (number === 0 ? 'run' : String(number)))
                          .join(', ')
                        return (
                          <Link
                            key={id + anchor}
                            title={originalStatement}
                            className="app-focus inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground hover:underline"
                            aria-label={
                              investigation
                                ? source +
                                  ' · Checks ' +
                                  citation +
                                  ' · ' +
                                  investigation.confidence +
                                  ' confidence · ' +
                                  statement
                                : source + ' · Revision ' + revision + ' · ' + (originalStatement ?? statement)
                            }
                            href={
                              investigation
                                ? withProjectScope(
                                    '/quality-journeys/' +
                                      encodeURIComponent(journeyId) +
                                      '?investigationScenario=' +
                                      encodeURIComponent(investigation.scenarioId),
                                    project.id,
                                  ) +
                                  (investigation.citations.find(number => number > 0)
                                    ? '#investigation-check-' + investigation.citations.find(number => number > 0)
                                    : '#investigation')
                                : withProjectScope(
                                    '/knowledge/requirements/' + encodeURIComponent(id) + '?' + filters,
                                    project.id,
                                  ) +
                                  '#' +
                                  encodeURIComponent(anchor)
                            }
                          >
                            {source}
                            {investigation && ' · ' + investigation.confidence.toLowerCase() + ' · checks ' + citation}
                            {sources.length > 1 ? ' ' + (index + 1) : ''}
                            <ArrowUpRight aria-hidden className="size-3" />
                          </Link>
                        )
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )
        })
      )}
      {result && <KnowledgePages list={list} result={result} projectId={project.id} q={q} />}
    </div>
  )
}
