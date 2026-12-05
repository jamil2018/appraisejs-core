import { EntityCount, EntityHeader, EntitySearch, entityToolbarClass } from '@/components/data-state/entity-screen'
import { entityQuery } from '@/lib/entity-search'
import { getAllTestRunsAction } from '@/actions/test-run/test-run-actions'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { requireActiveProject } from '@/lib/active-project'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { requireExecutionModule } from '@/services/module/module-execution-scope'
import { withProjectScope } from '@/lib/project-scope'
import { Button } from '@/components/ui/button'
import type { Environment, Tag, TestRun, TestRunTestCase } from '@prisma/client'
import { Plus } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'

import TestRunTable from './test-run-table'

export const metadata: Metadata = {
  title: 'Appraise | Test Runs',
  description: 'Manage test runs and their execution results',
}

type TestRunRow = TestRun & { testCases: TestRunTestCase[]; tags: Tag[]; environment: Environment }

export default async function TestRuns({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; filter?: string; module?: string; cursor?: string; q?: string }>
}) {
  const { project: projectId, filter, module: moduleId, cursor, q } = await searchParams
  const project = await requireActiveProject(projectId)
  const query = entityQuery(q)
  const selectedModule = await requireExecutionModule(project.id, moduleId)
  const { data, error, success, message } = await getAllTestRunsAction(
    filter,
    { cursor, moduleId: selectedModule?.id, q: query },
    project.id,
  )
  const nextCursor =
    data && typeof data === 'object' && 'nextCursor' in data && typeof data.nextCursor === 'string'
      ? data.nextCursor
      : undefined
  const pageItems = data && typeof data === 'object' && 'items' in data && Array.isArray(data.items) ? data.items : null
  const rows = (pageItems ?? []) as TestRunRow[]

  const filtered = filter === 'recentFailed'
  const createHref = moduleExecutionHref('/test-runs/create', project.id, selectedModule?.id)
  const listHref = moduleExecutionHref('/test-runs', project.id, selectedModule?.id)
  const viewKey = [project.id, selectedModule?.id, filter, cursor, query].join(':')

  const hasError = success === false || Boolean(error) || pageItems === null
  const search = (
    <div className={entityToolbarClass + ' flex-1'}>
      <EntitySearch
        action="/test-runs"
        label="Search test runs"
        query={query}
        params={{ project: project.id, module: selectedModule?.id, filter: filtered ? filter : undefined }}
      />
      {!hasError && <EntityCount count={rows.length} singular="run" pageOnly={Boolean(cursor || nextCursor)} />}
    </div>
  )
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader
        title={selectedModule ? `${selectedModule.name} · Runs` : 'Test Runs'}
        context={project.displayName}
        description={
          selectedModule ? 'Runs that include checks from this module. Results show the whole run.' : undefined
        }
      >
        {selectedModule ? (
          <>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={moduleExecutionHref('/reports', project.id, selectedModule.id)} />}
            >
              Module reports
            </Button>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={withProjectScope('/test-runs', project.id)} />}
            >
              All project runs
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            nativeButton={false}
            render={
              <Link
                prefetch={false}
                href={withProjectScope(filtered ? '/test-runs/ci?filter=recentFailed' : '/test-runs/ci', project.id)}
              />
            }
          >
            GitHub Actions status
          </Button>
        )}
        <Button render={<Link href={createHref} />} nativeButton={false}>
          <Plus aria-hidden="true" data-icon="inline-start" /> Create Test Run
        </Button>
      </EntityHeader>
      {filtered && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          Recent failures
          <Button
            variant="ghost"
            size="sm"
            nativeButton={false}
            render={<Link href={moduleExecutionHref('/test-runs', project.id, selectedModule?.id, { q: query })} />}
          >
            View all runs
          </Button>
        </div>
      )}
      {(hasError || rows.length === 0) && search}
      {hasError ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load test runs</AlertTitle>
          <AlertDescription>{error || message || 'Try refreshing this page.'}</AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <CollectionEmpty
          title={
            cursor
              ? 'No more runs'
              : query
                ? 'No matching runs'
                : filtered
                  ? 'No recent failed runs'
                  : 'No test runs yet'
          }
        >
          <Button nativeButton={false} render={<Link href={filtered || cursor || query ? listHref : createHref} />}>
            {filtered || query ? 'Clear filters' : cursor ? 'Back to newest runs' : 'Create a run'}
          </Button>
        </CollectionEmpty>
      ) : (
        <TestRunTable
          key={viewKey}
          initialData={rows}
          searchToolbar={search}
          q={query}
          cursor={cursor}
          filter={filtered ? 'recentFailed' : 'all'}
          moduleId={selectedModule?.id}
        />
      )}
      {(cursor || nextCursor) && (
        <nav aria-label="Run pages" className="flex gap-4 text-sm">
          {cursor && (
            <Link
              className="app-focus text-info underline"
              href={moduleExecutionHref('/test-runs', project.id, selectedModule?.id, { filter, q: query })}
            >
              Newest runs
            </Link>
          )}
          {nextCursor && (
            <Link
              className="app-focus text-info underline"
              href={moduleExecutionHref('/test-runs', project.id, selectedModule?.id, {
                filter,
                q: query,
                cursor: nextCursor,
              })}
            >
              Older runs
            </Link>
          )}
        </nav>
      )}
    </div>
  )
}
