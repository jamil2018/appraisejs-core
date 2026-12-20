import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { artifactParameters } from './artifact-parameters'
import Link from 'next/link'
import { Archive, Download, ExternalLink } from 'lucide-react'

import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import PageHeader from '@/components/typography/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { requireActiveProject } from '@/lib/active-project'
import { listQualityJourneyArtifactLibrary } from '@/services/coordinator/quality-journey-artifact-library-service'
import { ServiceError } from '@/services/shared/errors'

type PageProps = {
  params: Promise<{ journeyId: string }>
  searchParams?: Promise<{ project?: string; kind?: string; query?: string; offset?: string }>
}

export const metadata: Metadata = { title: 'Journey Artifact Library' }

function label(value: string) {
  return value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, character => character.toUpperCase())
}

function integer(value: string | undefined) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

function href(journeyId: string, projectId: string, values: Record<string, string | undefined>) {
  const parameters = new URLSearchParams({ project: projectId })
  for (const [key, value] of Object.entries(values)) if (value) parameters.set(key, value)
  return `/quality-journeys/${encodeURIComponent(journeyId)}/artifacts?${parameters}`
}

export default async function QualityJourneyArtifactLibraryPage({ params, searchParams }: PageProps) {
  const [{ journeyId }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query?.project)
  const offset = integer(query?.offset)
  const library = await listQualityJourneyArtifactLibrary({
    journeyId,
    targetProjectId: project.id,
    kind: query?.kind,
    query: query?.query,
    offset,
  }).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') return notFound()
    throw error
  })
  const outOfRange = library.offset > 0 && !library.entries.length && library.total > 0
  const hasPrevious = library.offset > 0
  const hasNext = library.offset + library.entries.length < library.total

  return (
    <div className="space-y-4">
      <header className="space-y-3">
        <Button
          size="sm"
          variant="ghost"
          nativeButton={false}
          render={
            <Link
              href={`/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(project.id)}`}
            />
          }
        >
          Back to journey
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-2">
            <PageHeader>
              <span className="flex items-center gap-3">
                <Archive aria-hidden="true" className="size-7 text-primary sm:size-8" />
                Artifact library
              </span>
            </PageHeader>
            <HeaderSubtitle>
              Durable authored history for this journey. Historical artifacts remain readable after closure.
            </HeaderSubtitle>
          </div>
          <Button
            variant="outline"
            nativeButton={false}
            render={
              <Link
                href={`/quality-journeys/${encodeURIComponent(journeyId)}/artifacts/export?project=${encodeURIComponent(project.id)}`}
              />
            }
          >
            <Download aria-hidden="true" className="mr-2 size-4" />
            Export JSON
          </Button>
        </div>
        <div className="flex flex-wrap gap-2" aria-label="Artifact kind filters">
          <Button
            size="sm"
            variant={query?.kind ? 'outline' : 'secondary'}
            nativeButton={false}
            render={<Link href={href(journeyId, project.id, { query: query?.query })} />}
          >
            {query?.kind ? 'All' : `All (${library.total})`}
          </Button>
          {query?.kind && !library.kinds.some(kind => kind === query.kind) && (
            <Badge variant="outline" className="max-w-full whitespace-normal [overflow-wrap:anywhere]">
              {label(query.kind)}
            </Badge>
          )}
          {library.kinds.map(kind => (
            <Button
              key={kind}
              size="sm"
              variant={query?.kind === kind ? 'secondary' : 'outline'}
              nativeButton={false}
              render={<Link href={href(journeyId, project.id, { kind, query: query?.query })} />}
            >
              {label(kind)}
            </Button>
          ))}
        </div>
        <form className="flex flex-col gap-2 sm:flex-row sm:items-end" method="get">
          <input name="project" type="hidden" value={project.id} />
          {query?.kind ? <input name="kind" type="hidden" value={query.kind} /> : null}
          <label
            className="grid min-w-0 gap-1 text-sm font-medium sm:w-full sm:max-w-md"
            htmlFor="artifact-library-query"
          >
            Search artifacts
            <Input
              defaultValue={query?.query}
              id="artifact-library-query"
              maxLength={200}
              name="query"
              placeholder="Title, ID, revision, or hash"
              type="search"
            />
          </label>
          <Button type="submit">Search</Button>
        </form>
      </header>

      {outOfRange ? (
        <CollectionEmpty title="No more artifacts on this page">
          <Button
            nativeButton={false}
            variant="outline"
            render={<Link href={href(journeyId, project.id, { kind: query?.kind, query: query?.query })} />}
          >
            Back to first page
          </Button>
        </CollectionEmpty>
      ) : (
        <ArtifactEntries
          entries={library.entries}
          journeyId={journeyId}
          parameters={artifactParameters(project.id, query)}
          clearHref={query?.kind || query?.query ? href(journeyId, project.id, {}) : undefined}
        />
      )}

      {!outOfRange && (
        <nav className="flex items-center justify-between gap-3" aria-label="Artifact library pagination">
          {hasPrevious ? (
            <Button
              variant="outline"
              nativeButton={false}
              render={
                <Link
                  href={href(journeyId, project.id, {
                    kind: query?.kind,
                    query: query?.query,
                    offset: String(Math.max(0, offset - library.limit)),
                  })}
                />
              }
            >
              Previous
            </Button>
          ) : (
            <Button disabled type="button" variant="outline">
              Previous
            </Button>
          )}
          <p className="text-sm text-muted-foreground">
            {library.total
              ? `${library.offset + 1}-${library.offset + library.entries.length} of ${library.total}`
              : '0 artifacts'}
          </p>
          {hasNext ? (
            <Button
              variant="outline"
              nativeButton={false}
              render={
                <Link
                  href={href(journeyId, project.id, {
                    kind: query?.kind,
                    query: query?.query,
                    offset: String(offset + library.limit),
                  })}
                />
              }
            >
              Next
            </Button>
          ) : (
            <Button disabled type="button" variant="outline">
              Next
            </Button>
          )}
        </nav>
      )}
    </div>
  )
}

type LibraryEntry = Awaited<ReturnType<typeof listQualityJourneyArtifactLibrary>>['entries'][number]
function ArtifactEntries({
  entries,
  journeyId,
  parameters,
  clearHref,
}: {
  entries: LibraryEntry[]
  journeyId: string
  parameters: string
  clearHref?: string
}) {
  return (
    <section className="space-y-3" aria-label="Journey artifacts">
      {entries.length ? (
        entries.map(entry => (
          <ArtifactCard key={entry.entryId} entry={entry} journeyId={journeyId} parameters={parameters} />
        ))
      ) : (
        <EmptyArtifacts clearHref={clearHref} />
      )}
    </section>
  )
}
function ArtifactCard({
  entry,
  journeyId,
  parameters,
}: {
  entry: LibraryEntry
  journeyId: string
  parameters: string
}) {
  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="text-base">{entry.title}</CardTitle>
          <CardDescription className="break-all font-mono text-xs">{entry.entryId}</CardDescription>
        </div>
        <Badge variant="outline" className="w-fit">
          {label(entry.kind)}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 break-all text-muted-foreground">
          {entry.sourceContentHash ?? 'No source content hash'} · {entry.createdAt.toLocaleString()}
        </p>
        <Button
          className="shrink-0"
          size="sm"
          variant="outline"
          nativeButton={false}
          render={
            <Link
              href={`/quality-journeys/${encodeURIComponent(journeyId)}/artifacts/${encodeURIComponent(entry.entryId)}?${parameters}`}
            />
          }
        >
          Inspect <ExternalLink aria-hidden="true" className="ml-2 size-3.5" />
        </Button>
      </CardContent>
    </Card>
  )
}
function EmptyArtifacts({ clearHref }: { clearHref?: string }) {
  return (
    <CollectionEmpty
      title="No matching artifacts"
      description="Try another artifact kind or return after the journey records durable output."
    >
      {clearHref && (
        <Button variant="outline" nativeButton={false} render={<Link href={clearHref} />}>
          Clear filters
        </Button>
      )}
    </CollectionEmpty>
  )
}
