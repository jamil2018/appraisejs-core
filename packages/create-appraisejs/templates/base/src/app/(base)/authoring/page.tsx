import { ScenarioPreviewFocus } from './scenario-preview-focus'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Plus } from 'lucide-react'
import { CollectionEmpty, CollectionHeader } from '@/components/data-state/collection-layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { authoringHref, withAuthoringReturn, type AuthoringLocation } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'
import {
  listAuthoringModules,
  listAuthoringScenarios,
  listModuleLocators,
  type AuthoringModule,
  type AuthoringScenario,
} from '@/services/authoring/authoring-browser'
import { scenarioDraftHref } from '@/lib/authoring-location'
import { listScenarioDrafts } from '@/services/authoring/scenario-draft-service'
import { NewScenarioForm } from './new-scenario-form'
import { ScenarioTableRegion } from './scenario-table-region'

export const metadata = { title: 'Authoring | AppraiseJS' }
const linkClass = 'app-focus rounded-sm font-medium text-info underline underline-offset-4'
const formats = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function normalize(params: Record<string, string | string[] | undefined>): AuthoringLocation {
  const field = (key: string) => {
    const value = params[key]
    return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined
  }
  const view = field('view')
  const outcome = field('outcome')
  const page = Number(field('page'))
  return {
    module: field('module'),
    suite: field('suite'),
    view: view === 'suites' || view === 'locators' ? view : undefined,
    q: field('q'),
    outcome: outcome === 'PASSED' || outcome === 'FAILED' || outcome === 'not-run' ? outcome : undefined,
    page: Number.isSafeInteger(page) && page > 1 ? page : undefined,
    preview: field('preview'),
    create: field('create') === 'scenario' ? 'scenario' : undefined,
  }
}

function recordHref(route: string, id: string, projectId: string, back: string) {
  return withAuthoringReturn(withProjectScope(route + '/' + encodeURIComponent(id), projectId), back)
}

async function ModuleLocators({ projectId, module }: { projectId: string; module: AuthoringModule }) {
  const rows = await listModuleLocators(projectId, module.id)
  const back = authoringHref(projectId, { module: module.id, view: 'locators' })
  return (
    <>
      <CollectionHeader title="Locators">
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={withProjectScope('/locators', projectId)} />}
        >
          Project locators
        </Button>
      </CollectionHeader>
      {rows.length === 0 ? (
        <CollectionEmpty title="No locators in this module yet" />
      ) : (
        <Table scrollLabel="Module locators">
          <TableHeader>
            <TableRow>
              <TableHead>Locator</TableHead>
              <TableHead>Group</TableHead>
              <TableHead>Used by scenarios</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(locator => (
              <TableRow key={locator.id}>
                <TableCell className="max-w-72">
                  <Link
                    className={linkClass}
                    href={withProjectScope('/locators/modify/' + encodeURIComponent(locator.id), projectId)}
                  >
                    {locator.name}
                  </Link>
                  <code className="block break-all text-xs text-muted-foreground">{locator.value}</code>
                </TableCell>
                <TableCell>{locator.group ?? 'Ungrouped'}</TableCell>
                <TableCell>
                  {locator.uses.length > 0 ? (
                    <ul className="space-y-1">
                      {locator.uses.map(testCase => (
                        <li key={testCase.id}>
                          <Link className={linkClass} href={recordHref('/test-cases', testCase.id, projectId, back)}>
                            {testCase.title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    '—'
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}

function ModuleSuites({ projectId, module }: { projectId: string; module: AuthoringModule }) {
  const createUrl = withProjectScope('/test-suites/create?' + new URLSearchParams({ module: module.id }), projectId)
  return (
    <>
      <CollectionHeader title="Test suites">
        <Button nativeButton={false} render={<Link href={createUrl} />}>
          <Plus aria-hidden="true" /> New suite
        </Button>
      </CollectionHeader>
      {module.suites.length === 0 ? (
        <CollectionEmpty title="No suites in this module yet" />
      ) : (
        <Table scrollLabel="Module suites">
          <TableHeader>
            <TableRow>
              <TableHead>Suite</TableHead>
              <TableHead>Scenarios</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {module.suites.map(suite => {
              const scope = { module: module.id, suite: suite.id }
              return (
                <TableRow key={suite.id}>
                  <TableCell>
                    <Link className={linkClass} href={authoringHref(projectId, scope)}>
                      {suite.name}
                    </Link>
                    {suite.description && <p className="text-sm text-muted-foreground">{suite.description}</p>}
                  </TableCell>
                  <TableCell>{suite.scenarioCount}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-3">
                      <Link
                        className={linkClass}
                        href={authoringHref(projectId, { ...scope, create: 'scenario' })}
                        aria-label={'Add scenario to ' + suite.name}
                      >
                        Add scenario
                      </Link>
                      <Link
                        className={linkClass}
                        href={withProjectScope('/test-suites/modify/' + encodeURIComponent(suite.id), projectId)}
                        aria-label={'Edit suite ' + suite.name}
                      >
                        Edit suite
                      </Link>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
    </>
  )
}

function ScenarioFilters({
  projectId,
  selection,
  modules,
}: {
  projectId: string
  selection: AuthoringLocation
  modules: AuthoringModule[]
}) {
  const selectClass = 'app-focus min-h-9 rounded-lg border border-input bg-background px-2.5 text-sm'
  return (
    <form
      action="/authoring"
      className="flex flex-wrap items-end gap-2"
      aria-label="Scenario filters"
      key={authoringHref(projectId, { ...selection, page: undefined, preview: undefined })}
    >
      <input type="hidden" name="project" value={projectId} />
      {selection.module && <input type="hidden" name="module" value={selection.module} />}
      <label className="grid flex-1 basis-40 gap-1 text-sm">
        Search scenarios
        <Input
          placeholder="Name, module or suite"
          name="q"
          type="search"
          maxLength={256}
          defaultValue={selection.q ?? ''}
        />
      </label>
      <div className="grid max-w-64 gap-1 text-sm">
        <label htmlFor="authoring-suite-filter">Suite</label>
        <select id="authoring-suite-filter" className={selectClass} name="suite" defaultValue={selection.suite ?? ''}>
          <option value="">All suites</option>
          {modules.map(
            module =>
              module.suites.length > 0 && (
                <optgroup key={module.id} label={module.label}>
                  {module.suites.map(suite => (
                    <option key={suite.id} value={suite.id}>
                      {suite.name}
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
      </div>
      <div className="grid gap-1 text-sm">
        <label htmlFor="authoring-outcome-filter">Last result</label>
        <select
          id="authoring-outcome-filter"
          className={selectClass}
          name="outcome"
          defaultValue={selection.outcome ?? ''}
        >
          <option value="">Any result</option>
          <option value="PASSED">Passed</option>
          <option value="FAILED">Failed</option>
          <option value="not-run">Not run</option>
        </select>
      </div>
      <Button type="submit" variant="outline">
        Apply filters
      </Button>
    </form>
  )
}

function caseReturn(projectId: string, selection: AuthoringLocation, id: string) {
  return authoringHref(projectId, selection) + '#scenario-' + encodeURIComponent(id)
}

function LastRun({ row, projectId, back }: { row: AuthoringScenario; projectId: string; back: string }) {
  const run = row.TestRunTestCase[0]
  if (!run) return <span className="text-muted-foreground">Not run</span>
  const reportId = run.reportTestCases[0]?.reportId
  return (
    <div className="space-y-0.5">
      <Link
        className={linkClass}
        href={recordHref(reportId ? '/reports' : '/test-runs', reportId ?? run.testRun.id, projectId, back)}
      >
        {reportId ? 'Report' : 'Run'} ·{' '}
        {run.result === 'PASSED' ? 'Passed' : run.result === 'FAILED' ? 'Failed' : 'Untested'}
      </Link>
      {run.testRun.completedAt && (
        <p className="text-xs text-muted-foreground">{formats.format(run.testRun.completedAt)}</p>
      )}
    </div>
  )
}

function ScenarioTable({
  projectId,
  selection,
  rows,
}: {
  projectId: string
  selection: AuthoringLocation
  rows: AuthoringScenario[]
}) {
  return (
    <ScenarioTableRegion viewKey={authoringHref(projectId, { ...selection, preview: undefined })}>
      <TableHeader>
        <TableRow>
          <TableHead>Scenario</TableHead>
          <TableHead>Module / suite</TableHead>
          <TableHead>Last run</TableHead>
          <TableHead className="sr-only">Preview</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(row => {
          const back = caseReturn(projectId, selection, row.id)
          return (
            <TableRow
              key={row.id}
              id={'scenario-' + row.id}
              className="scroll-mt-16"
              data-active={selection.preview === row.id}
            >
              <TableCell>
                <Link className={linkClass} href={recordHref('/test-cases', row.id, projectId, back)}>
                  {row.title}
                </Link>
                {!row._count.steps && <p className="text-xs text-muted-foreground">No steps yet</p>}
              </TableCell>
              <TableCell>
                {row.TestSuite.length ? (
                  <ul>
                    {row.TestSuite.map(suite => (
                      <li key={suite.id}>
                        {suite.module.name} / {suite.name}
                      </li>
                    ))}
                  </ul>
                ) : (
                  'Unassigned'
                )}
              </TableCell>
              <TableCell>
                <LastRun row={row} projectId={projectId} back={back} />
              </TableCell>
              <TableCell>
                <Button
                  variant="ghost"
                  size="sm"
                  nativeButton={false}
                  render={
                    <Link
                      href={authoringHref(projectId, { ...selection, preview: row.id }) + '#scenario-preview'}
                      aria-label={'Preview ' + row.title}
                      data-scenario-preview-trigger
                    />
                  }
                >
                  Preview
                </Button>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </ScenarioTableRegion>
  )
}

export default async function AuthoringPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [project, params] = await Promise.all([requireActiveProjectForMutation(), searchParams])
  const projectId = project.id
  const selection = normalize(params)
  const modules = await listAuthoringModules(projectId)
  const selectedModule = modules.find(item => item.id === selection.module)
  const scope = selectedModule ? [selectedModule] : modules
  const suite = scope.flatMap(item => item.suites).find(item => item.id === selection.suite)
  if ((selection.module && !selectedModule) || (selection.suite && !suite) || (selection.view && !selectedModule))
    notFound()

  const heading = selectedModule && <p className="text-sm font-medium text-muted-foreground">{selectedModule.label}</p>
  if (selectedModule && selection.view === 'suites')
    return (
      <div className="space-y-4">
        {heading}
        <ModuleSuites module={selectedModule} projectId={projectId} />
      </div>
    )
  if (selectedModule && selection.view === 'locators')
    return (
      <div className="space-y-4">
        {heading}
        <ModuleLocators module={selectedModule} projectId={projectId} />
      </div>
    )

  const { rows, total, page, pages } = await listAuthoringScenarios(projectId, selection)
  const browse = { ...selection, create: undefined, page: page > 1 ? page : undefined }
  const preview = rows.find(row => row.id === selection.preview)
  const returnTo = authoringHref(projectId, browse)
  const drafts = suite || !selectedModule ? await listScenarioDrafts(projectId, suite?.id) : []

  return (
    <div className="min-w-0 space-y-4">
      {heading}
      <CollectionHeader title={suite?.name ?? (selectedModule ? 'Test scenarios' : 'All scenarios')}>
        {!selectedModule && !suite && (
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href={withProjectScope('/authoring/playwright-export', projectId)} />}
          >
            Export project to Playwright
          </Button>
        )}
        <Button
          nativeButton={false}
          render={<Link href={authoringHref(projectId, { ...browse, create: 'scenario' })} />}
        >
          <Plus aria-hidden="true" /> New scenario
        </Button>
      </CollectionHeader>
      {selection.create && (
        <NewScenarioForm
          key={returnTo}
          projectId={projectId}
          modules={scope}
          moduleId={selectedModule?.id}
          suiteId={suite?.id}
          returnTo={returnTo}
        />
      )}
      <Link className={linkClass} href={scenarioDraftHref(projectId, 'new', suite?.id, selectedModule?.id)}>
        New guided draft
      </Link>
      {drafts.length > 0 && (
        <section aria-label="Scenario drafts" className="app-subtle-surface space-y-2 rounded-xl border p-3">
          <h2 className="font-semibold">Scenario drafts</h2>
          <ul className="space-y-1">
            {drafts.map(draft => (
              <li key={draft.id} className="flex flex-wrap items-center gap-2">
                <Link className={linkClass} href={scenarioDraftHref(projectId, draft.id)}>
                  {draft.title}
                </Link>
                <span className="text-sm text-muted-foreground">
                  {draft.publication ? `Published · version ${draft.publication.version}` : 'Draft / Not runnable'}
                </span>
                {draft.publication?.caseId && (
                  <Link
                    className={linkClass}
                    href={recordHref('/test-cases', draft.publication.caseId, projectId, returnTo)}
                  >
                    Open published scenario
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <ScenarioPreviewFocus scenarioId={preview?.id} />
      <ScenarioFilters projectId={projectId} selection={browse} modules={scope} />
      <div className={preview ? 'grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]' : 'min-w-0'}>
        {rows.length > 0 ? (
          <ScenarioTable rows={rows} projectId={projectId} selection={browse} />
        ) : (
          <CollectionEmpty title="No scenarios match this view" />
        )}
        {preview && (
          <aside
            className="app-subtle-surface order-first min-w-0 space-y-3 rounded-xl border p-3 xl:order-none"
            id="scenario-preview"
            tabIndex={-1}
            aria-label="Scenario preview"
          >
            <div className="flex items-start justify-between gap-2">
              <h2 className="min-w-0 break-words font-semibold">{preview.title}</h2>
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={
                  <Link
                    href={authoringHref(projectId, { ...browse, preview: undefined }) + '#scenario-' + preview.id}
                  />
                }
              >
                Close preview
              </Button>
            </div>
            {preview.description && (
              <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{preview.description}</p>
            )}
            <LastRun row={preview} projectId={projectId} back={caseReturn(projectId, browse, preview.id)} />
            <Link
              className={linkClass}
              href={recordHref('/test-cases', preview.id, projectId, caseReturn(projectId, browse, preview.id))}
            >
              Open scenario
            </Link>
          </aside>
        )}
      </div>
      <nav aria-label="Scenario pages" className="flex flex-wrap items-center justify-end gap-3 text-sm">
        <span className="mr-auto text-muted-foreground">
          {total} {total === 1 ? 'scenario' : 'scenarios'}
        </span>
        {page > 1 && (
          <Link
            className={linkClass}
            href={authoringHref(projectId, { ...browse, page: page - 1, preview: undefined })}
          >
            Previous
          </Link>
        )}
        {pages > 1 && (
          <span>
            Page {page} of {pages}
          </span>
        )}
        {page < pages && (
          <Link
            className={linkClass}
            href={authoringHref(projectId, { ...browse, page: page + 1, preview: undefined })}
          >
            Next
          </Link>
        )}
      </nav>
    </div>
  )
}
