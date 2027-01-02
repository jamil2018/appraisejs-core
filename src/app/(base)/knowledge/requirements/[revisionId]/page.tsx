import Link from 'next/link'
import { notFound } from 'next/navigation'

import { EntityHeader } from '@/components/data-state/entity-screen'
import { entityQuery } from '@/lib/entity-search'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { requireActiveProject } from '@/lib/active-project'
import { journeyArtifactView } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import { getProjectKnowledgeRequirements } from '@/services/coordinator/project-knowledge-service'
import { ServiceError } from '@/services/shared/errors'

export const metadata = { title: 'Requirements' }

type KnowledgeRevision = Awaited<ReturnType<typeof getProjectKnowledgeRequirements>>
type Charter = NonNullable<KnowledgeRevision['charter']>

function DetailsList({ title, items }: { title: string; items: readonly string[] }) {
  if (!items.length) return null
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-foreground">
        {items.map(item => (
          <li key={item} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </section>
  )
}

function CharterDetails({ charter }: { charter: Charter }) {
  const obligations = new Map<string, Charter['obligations']>()
  for (const item of charter.obligations) {
    obligations.set(item.requirementId, [...(obligations.get(item.requirementId) ?? []), item])
  }

  return (
    <>
      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <DetailsList title="Objectives" items={charter.objectives} />
        <div className="grid gap-4 sm:grid-cols-2">
          <DetailsList title="Included" items={charter.scope.included} />
          <DetailsList title="Excluded" items={charter.scope.excluded} />
        </div>
      </section>

      <section aria-labelledby="knowledge-requirements-heading" className="space-y-3">
        <h2 id="knowledge-requirements-heading" className="text-base font-semibold">
          Requirements
        </h2>
        <ol className="space-y-3">
          {charter.requirements.map(requirement => (
            <li
              id={'requirement-' + requirement.requirementId}
              key={requirement.requirementId}
              className="space-y-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono text-xs text-selection">{requirement.requirementId}</span>
                <h3 className="break-words text-sm font-medium leading-6">{requirement.statement}</h3>
              </div>
              <DetailsList title="Sources" items={requirement.sourceRefs} />
              {(obligations.get(requirement.requirementId) ?? []).map(obligation => (
                <div key={obligation.obligationId} className="space-y-1 border-l-2 border-info-border pl-3">
                  <p className="text-sm leading-6">{obligation.statement}</p>
                  <DetailsList title="Acceptance signals" items={obligation.acceptanceSignals} />
                </div>
              ))}
            </li>
          ))}
        </ol>
      </section>

      <section className="grid gap-5 rounded-xl border border-border bg-card p-4 sm:grid-cols-2">
        <DetailsList title="Actors" items={charter.actors} />
        <DetailsList title="Constraints" items={charter.constraints} />
        <DetailsList title="Assumptions" items={charter.assumptions} />
        <DetailsList title="Risks" items={charter.risks} />
        <DetailsList title="Overall acceptance signals" items={charter.acceptanceSignals} />
      </section>
    </>
  )
}

function RequirementsContent({ charter }: { charter: KnowledgeRevision['charter'] }) {
  if (charter) return <CharterDetails charter={charter} />
  return (
    <section role="status" className="space-y-2 rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Saved structure unavailable</h2>
      <p className="text-sm leading-6 text-muted-foreground">
        This historical requirements revision has an incomplete structure. The saved revision is still linked to its
        Journey.
      </p>
    </section>
  )
}

function RequirementsView({
  revision,
  projectId,
  inArtifactView,
  list,
  q,
  page,
}: {
  revision: KnowledgeRevision
  projectId: string
  list: boolean
  inArtifactView: boolean
  q: string
  page?: string
}) {
  const params = new URLSearchParams()
  if (list) params.set('display', 'list')
  if (q) params.set('q', q)
  if (page && /^\d{1,12}$/.test(page)) params.set('page', page)
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader
        title={`Requirements · Revision ${revision.revision}`}
        context={revision.journeyTitle}
        description={`Saved ${revision.createdAt.toLocaleString()}`}
        back={
          inArtifactView
            ? undefined
            : { href: withProjectScope('/knowledge?' + params, projectId), label: 'Understandings' }
        }
      >
        <Badge variant="outline">{revision.status}</Badge>
        {!inArtifactView && (
          <Button
            variant="outline"
            nativeButton={false}
            render={
              <Link href={withProjectScope(`/quality-journeys/${encodeURIComponent(revision.journeyId)}`, projectId)} />
            }
          >
            Open Journey
          </Button>
        )}
      </EntityHeader>
      <RequirementsContent charter={revision.charter} />
      {!inArtifactView && revision.observations.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Browser observations</h2>
          {revision.observations.map(fact => (
            <p key={fact.observationId} id={'observation-' + fact.observationId} className="text-sm">
              <code>{fact.route}</code> · {fact.statement}{' '}
              <span className="text-xs text-muted-foreground">{new Date(fact.observedAt).toLocaleDateString()}</span>
            </p>
          ))}
        </section>
      )}
    </div>
  )
}

export default async function RequirementsDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ revisionId: string }>
  searchParams?: Promise<{ project?: string; view?: string; display?: string; q?: string; page?: string }>
}) {
  const [{ revisionId }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query?.project)
  const revision = await getProjectKnowledgeRequirements({ targetProjectId: project.id, revisionId }).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  return (
    <RequirementsView
      revision={revision}
      projectId={project.id}
      list={query?.display === 'list'}
      q={entityQuery(query?.q)}
      page={query?.page}
      inArtifactView={query?.view === journeyArtifactView}
    />
  )
}
