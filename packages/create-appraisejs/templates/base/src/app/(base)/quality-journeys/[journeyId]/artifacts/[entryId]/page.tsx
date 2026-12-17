export const metadata = { title: 'Journey Artifact' }

import { artifactParameters } from '../artifact-parameters'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PageHeader from '@/components/typography/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { requireActiveProject } from '@/lib/active-project'
import { journeyArtifactView } from '@/lib/quality-journey/artifact-viewer'
import { getQualityJourneyLibraryArtifact } from '@/services/coordinator/quality-journey-artifact-library-service'
import { ServiceError } from '@/services/shared/errors'

import { ArtifactDetailContent, artifactDisplayTitle } from './artifact-detail-content'

type PageProps = {
  params: Promise<{ journeyId: string; entryId: string }>
  searchParams?: Promise<{ project?: string; view?: string; kind?: string; query?: string; offset?: string }>
}

function label(value: string) {
  return value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, character => character.toUpperCase())
}

export default async function QualityJourneyArtifactDetailPage({ params, searchParams }: PageProps) {
  const [{ journeyId, entryId: encodedEntryId }, query] = await Promise.all([params, searchParams])
  let entryId: string
  try {
    entryId = decodeURIComponent(encodedEntryId)
  } catch {
    notFound()
  }
  const project = await requireActiveProject(query?.project)
  const artifact = await getQualityJourneyLibraryArtifact({ journeyId, targetProjectId: project.id, entryId }).catch(
    error => {
      if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
      throw error
    },
  )

  const embedded = query?.view === journeyArtifactView

  return (
    <div className="min-w-0 space-y-4 overflow-x-clip [overflow-wrap:anywhere]">
      {query?.view !== journeyArtifactView && (
        <Button
          size="sm"
          variant="ghost"
          nativeButton={false}
          render={
            <Link
              href={`/quality-journeys/${encodeURIComponent(journeyId)}/artifacts?${artifactParameters(project.id, query)}`}
            />
          }
        >
          Back to artifact library
        </Button>
      )}
      {(!embedded || artifact.entry.kind !== 'REQUIREMENT_REVISION') && (
        <header className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <PageHeader className="min-w-0 break-words">{artifactDisplayTitle(artifact.entry)}</PageHeader>
            <Badge variant="outline">{label(artifact.entry.kind)}</Badge>
          </div>
        </header>
      )}
      <ArtifactDetailContent entry={artifact.entry} projectId={project.id} embedded={embedded} />
    </div>
  )
}
