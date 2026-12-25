import prisma from '@/config/db-config'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { EntityCount, EntityHeader, EntitySearch, entityToolbarClass } from '@/components/data-state/entity-screen'
import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import { entityQuery } from '@/lib/entity-search'
import { getAllReportsAction } from '@/actions/reports/report-actions'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import type { Metadata } from 'next'
import Link from 'next/link'
import { requireActiveProject } from '@/lib/active-project'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { requireExecutionModule } from '@/services/module/module-execution-scope'
import { withProjectScope } from '@/lib/project-scope'
import { listReportComparisonOptions } from '@/services/report/report-service'

import { isValidReportList } from './report-detail-helpers'
import { ReportComparison } from './report-comparison'
import ReportTable from './report-table'

export const metadata: Metadata = {
  title: 'Reports',
  description: 'Manage reports for test runs',
}

export default async function Reports({
  searchParams,
}: {
  searchParams: Promise<{
    project?: string
    module?: string
    q?: string
    cursor?: string
    baseline?: string | string[]
    candidate?: string | string[]
  }>
}) {
  const { project, module: moduleId, baseline, candidate, q, cursor } = await searchParams
  const activeProject = await requireActiveProject(project)
  const selectedModule = await requireExecutionModule(activeProject.id, moduleId)
  const runsHref = moduleExecutionHref('/test-runs', activeProject.id, selectedModule?.id)
  const createHref = moduleExecutionHref('/test-runs/create', activeProject.id, selectedModule?.id)
  const query = entityQuery(q)
  const { data, error, success, message } = await getAllReportsAction(
    { moduleId: selectedModule?.id, cursor, q: query },
    activeProject.id,
  )
  const pageItems = data && typeof data === 'object' && 'items' in data ? data.items : undefined
  const nextCursor =
    data && typeof data === 'object' && 'nextCursor' in data && typeof data.nextCursor === 'string'
      ? data.nextCursor
      : undefined
  const invalidData = !error && success !== false && !isValidReportList(pageItems)
  const journeys = selectedModule
    ? []
    : await prisma.qualityJourney.findMany({
        where: { targetProjectId: activeProject.id, stage: 'CLOSED', closure: { isNot: null } },
        select: {
          id: true,
          closure: { select: { closedAt: true } },
          revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true } },
        },
        orderBy: { closure: { closedAt: 'desc' } },
      })
  const reports = isValidReportList(pageItems) ? pageItems : []
  const hasError = success === false || Boolean(error) || invalidData
  const baselineId = typeof baseline === 'string' ? baseline : undefined
  const candidateId = typeof candidate === 'string' ? candidate : undefined
  const comparisonOptions = hasError
    ? []
    : await listReportComparisonOptions(activeProject.id, {
        moduleId: selectedModule?.id,
        pageReports: reports,
        selectedIds: [baselineId ?? '', candidateId ?? ''],
      })
  const clearHref = moduleExecutionHref('/reports', activeProject.id, selectedModule?.id)
  const search = (
    <div className={entityToolbarClass + ' flex-1'}>
      <EntitySearch
        action="/reports"
        query={query}
        label="Search reports"
        params={{
          project: activeProject.id,
          module: selectedModule?.id,
          baseline: baselineId,
          candidate: candidateId,
        }}
      />
      {!hasError && <EntityCount count={reports.length} singular="report" pageOnly={Boolean(cursor || nextCursor)} />}
    </div>
  )

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader
        title={selectedModule ? `${selectedModule.name} · Reports` : 'Reports'}
        context={activeProject.displayName}
        description={selectedModule ? 'Reports show the full run, including checks from other modules.' : undefined}
      >
        {selectedModule && (
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href={withProjectScope('/reports', activeProject.id)} />}
          >
            All project reports
          </Button>
        )}
        <Button nativeButton={false} render={<Link href={runsHref} />}>
          {selectedModule ? 'Module runs' : 'View runs'}
        </Button>
      </EntityHeader>
      {journeys.length > 0 && (
        <>
          <section aria-label="Journey Reports" className="space-y-2">
            <h2 className="font-semibold">Journey Reports</h2>
            <ul className="max-h-64 divide-y overflow-auto rounded-xl border bg-card">
              {journeys.map(journey => (
                <li key={journey.id}>
                  <Link
                    className="app-focus flex flex-wrap items-center justify-between gap-2 p-3 text-sm hover:bg-secondary"
                    href={withProjectScope('/quality-journeys/' + encodeURIComponent(journey.id), activeProject.id)}
                  >
                    <span className="line-clamp-2 flex-1 text-info [overflow-wrap:anywhere]">
                      {journey.revisions[0]
                        ? qualityJourneyRequirementSummary(journey.revisions[0].contentJson)
                        : journey.id}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Closed · {journey.closure?.closedAt.toUTCString()}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
          <h2 className="font-semibold">Test Run Reports</h2>
        </>
      )}
      {(hasError || reports.length === 0) && search}
      {hasError ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load reports</AlertTitle>
          <AlertDescription>{error || message || 'The report data could not be read.'}</AlertDescription>
        </Alert>
      ) : reports.length === 0 ? (
        <CollectionEmpty
          title={query ? 'No matching reports' : cursor ? 'No older reports' : 'No completed-run reports yet'}
          description={query ? 'Try a different report or run name.' : 'Reports appear after a run completes.'}
        >
          <Button nativeButton={false} render={<Link href={query || cursor ? clearHref : runsHref} />}>
            {query ? 'Clear filters' : cursor ? 'Back to newest reports' : 'View runs'}
          </Button>
          {!query && !cursor && (
            <Button variant="outline" nativeButton={false} render={<Link href={createHref} />}>
              Prepare an independent run
            </Button>
          )}
        </CollectionEmpty>
      ) : (
        <ReportTable reports={reports} moduleId={selectedModule?.id} q={query} searchToolbar={search} />
      )}
      {(cursor || nextCursor) && (
        <nav aria-label="Report pages" className="flex gap-4 text-sm">
          {cursor && (
            <Link
              className="app-focus text-info underline"
              href={moduleExecutionHref('/reports', activeProject.id, selectedModule?.id, { q: query })}
            >
              Newest reports
            </Link>
          )}
          {nextCursor && (
            <Link
              className="app-focus text-info underline"
              href={moduleExecutionHref('/reports', activeProject.id, selectedModule?.id, {
                q: query,
                cursor: nextCursor,
              })}
            >
              Older reports
            </Link>
          )}
        </nav>
      )}
      {!hasError && comparisonOptions.length > 1 && (
        <EvidenceDisclosure title="Compare reports" defaultOpen={Boolean(baseline && candidate)}>
          <ReportComparison
            projectId={activeProject.id}
            moduleId={selectedModule?.id}
            options={comparisonOptions}
            q={query}
            cursor={cursor}
            baselineReportId={baselineId}
            candidateReportId={candidateId}
          />
        </EvidenceDisclosure>
      )}
    </div>
  )
}
