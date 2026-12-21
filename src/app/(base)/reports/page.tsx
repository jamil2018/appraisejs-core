import prisma from '@/config/db-config'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { EntityCount, EntityHeader, EntitySearch, entityToolbarClass } from '@/components/data-state/entity-screen'
import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import { entityQuery, matchesEntityQuery } from '@/lib/entity-search'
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
    baseline?: string | string[]
    candidate?: string | string[]
  }>
}) {
  const { project, module: moduleId, baseline, candidate, q } = await searchParams
  const activeProject = await requireActiveProject(project)
  const selectedModule = await requireExecutionModule(activeProject.id, moduleId)
  const runsHref = moduleExecutionHref('/test-runs', activeProject.id, selectedModule?.id)
  const createHref = moduleExecutionHref('/test-runs/create', activeProject.id, selectedModule?.id)
  const { data, error, success, message } = await getAllReportsAction(selectedModule?.id, activeProject.id)
  const invalidData = !error && success !== false && !isValidReportList(data)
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
  const allReports = isValidReportList(data) ? data : []
  const hasError = success === false || Boolean(error) || invalidData
  const query = entityQuery(q)
  const reports = allReports.filter(report => matchesEntityQuery(query, report.name, report.testRun.name))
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
          baseline: typeof baseline === 'string' ? baseline : undefined,
          candidate: typeof candidate === 'string' ? candidate : undefined,
        }}
      />
      {!hasError && <EntityCount count={reports.length} singular="report" />}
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
          title={query ? 'No matching reports' : 'No completed-run reports yet'}
          description={query ? 'Try a different report or run name.' : 'Reports appear after a run completes.'}
        >
          <Button nativeButton={false} render={<Link href={query ? clearHref : runsHref} />}>
            {query ? 'Clear filters' : 'View runs'}
          </Button>
          {!query && (
            <Button variant="outline" nativeButton={false} render={<Link href={createHref} />}>
              Prepare an independent run
            </Button>
          )}
        </CollectionEmpty>
      ) : (
        <ReportTable reports={reports} moduleId={selectedModule?.id} q={query} searchToolbar={search} />
      )}
      {!hasError && allReports.length > 1 && (
        <EvidenceDisclosure title="Compare reports" defaultOpen={Boolean(baseline && candidate)}>
          <ReportComparison
            projectId={activeProject.id}
            moduleId={selectedModule?.id}
            reports={allReports}
            q={query}
            baselineReportId={typeof baseline === 'string' ? baseline : undefined}
            candidateReportId={typeof candidate === 'string' ? candidate : undefined}
          />
        </EvidenceDisclosure>
      )}
    </div>
  )
}
