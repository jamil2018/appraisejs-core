import { cn } from '@/lib/utils'
import { ScenarioPreviewFocus } from './scenario-preview-focus'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { FileSearch, Files, Layers3, MoreHorizontal, Plus, ScanLine } from 'lucide-react'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  EntityCount,
  EntityHeader,
  EntitySearch,
  EntitySearchInput,
  entityToolbarClass,
} from '@/components/data-state/entity-screen'
import { matchesEntityQuery } from '@/lib/entity-search'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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

export const metadata = { title: 'Authoring' }
const linkClass = 'app-focus rounded-sm font-medium text-info underline underline-offset-4'
const rowLinkClass =
  'app-focus rounded-sm font-medium text-foreground hover:text-primary hover:underline underline-offset-4'
const queryPanelClass = 'app-subtle-surface min-w-0 overflow-hidden'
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

async function ModuleLocators({
  projectId,
  module,
  query,
}: {
  projectId: string
  module: AuthoringModule
  query: string
}) {
  const { rows, groups } = await listModuleLocators(projectId, module.id)
  const back = authoringHref(projectId, { module: module.id, view: 'locators' })
  const searchParams = { project: projectId, module: module.id, view: 'locators' }
  const createHref = withAuthoringReturn(
    withProjectScope('/locators/create?' + new URLSearchParams({ module: module.id }), projectId),
    authoringHref(projectId, { module: module.id, view: 'locators', q: query }),
  )
  const sections = [
    ...groups.map(group => ({
      id: group.id,
      title: group.name,
      route: group.route,
      reused: group.moduleId !== module.id,
      rows: rows.filter(row => row.locatorGroupId === group.id),
    })),
    {
      id: 'ungrouped',
      title: 'Ungrouped locators',
      route: undefined,
      reused: false,
      rows: rows.filter(row => !row.locatorGroupId),
    },
  ]
    .map(group => ({
      ...group,
      rows: group.rows.filter(row => matchesEntityQuery(query, row.name, row.value, group.title, group.route)),
    }))
    .filter(group => group.rows.length || (!query && group.id !== 'ungrouped'))
  const count = sections.reduce((total, section) => total + section.rows.length, 0)

  return (
    <>
      <EntityHeader title="Locators" context={module.label}>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={withProjectScope('/locators', projectId)} />}
        >
          Project locators
        </Button>
        <Button nativeButton={false} render={<Link href={createHref} />}>
          <Plus aria-hidden="true" data-icon="inline-start" /> New locator
        </Button>
      </EntityHeader>
      <div className={entityToolbarClass}>
        <EntitySearch action="/authoring" params={searchParams} query={query} label="Search locators" />
        <EntityCount count={count} singular="locator" />
      </div>
      {sections.length === 0 ? (
        <CollectionEmpty
          title={query ? 'No matching locators' : 'No locators in this module yet'}
          description={
            query
              ? 'Try a different name, selector, group or route.'
              : 'Locators saved for this module will appear here.'
          }
          icon={<ScanLine />}
        >
          <Button variant="outline" nativeButton={false} render={<Link href={query ? back : createHref} />}>
            {query ? 'Clear filters' : 'New locator'}
          </Button>
        </CollectionEmpty>
      ) : (
        sections.map(section => (
          <section key={section.id} aria-labelledby={'locator-group-' + section.id} className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 id={'locator-group-' + section.id} className="text-base font-semibold">
                {section.title}
              </h2>
              {section.route && <code className="break-all text-xs text-muted-foreground">{section.route}</code>}
              {section.reused && <span className="text-xs text-muted-foreground">Reused from another module</span>}
            </div>
            {section.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No locators in this group yet.</p>
            ) : (
              <div className={queryPanelClass}>
                <Table scrollLabel={section.title + ' locators'} className="min-w-0">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Locator</TableHead>
                      <TableHead>Used by scenarios</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {section.rows.map(locator => (
                      <TableRow key={locator.id}>
                        <TableCell className="max-w-72">
                          <Link
                            className={rowLinkClass}
                            href={recordHref(
                              '/locators/modify',
                              locator.id,
                              projectId,
                              authoringHref(projectId, { module: module.id, view: 'locators', q: query }),
                            )}
                          >
                            {locator.name}
                          </Link>
                          <code className="block break-all text-xs text-muted-foreground">{locator.value}</code>
                        </TableCell>
                        <TableCell>
                          {locator.uses.length > 0 ? (
                            <ul className="space-y-1">
                              {locator.uses.map(testCase => (
                                <li key={testCase.id}>
                                  <Link
                                    className={linkClass}
                                    href={recordHref('/test-cases', testCase.id, projectId, back)}
                                  >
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
              </div>
            )}
          </section>
        ))
      )}
    </>
  )
}

function ModuleSuites({ projectId, module, query }: { projectId: string; module: AuthoringModule; query: string }) {
  const createUrl = withProjectScope('/test-suites/create?' + new URLSearchParams({ module: module.id }), projectId)
  const suites = module.suites.filter(suite => matchesEntityQuery(query, suite.name, suite.description))
  const clearHref = authoringHref(projectId, { module: module.id, view: 'suites' })
  return (
    <>
      <EntityHeader title="Test suites" context={module.label}>
        <Button nativeButton={false} render={<Link href={createUrl} />}>
          <Plus aria-hidden="true" data-icon="inline-start" /> New suite
        </Button>
      </EntityHeader>
      <div className={entityToolbarClass}>
        <EntitySearch
          action="/authoring"
          params={{ project: projectId, module: module.id, view: 'suites' }}
          query={query}
          label="Search suites"
        />
        <EntityCount count={suites.length} singular="suite" />
      </div>
      {suites.length === 0 ? (
        <CollectionEmpty
          title={query ? 'No matching suites' : 'No suites in this module yet'}
          description={
            query ? 'Try a different suite name or description.' : 'Create a suite to group this module’s scenarios.'
          }
          icon={<Layers3 />}
        >
          <Button variant="outline" nativeButton={false} render={<Link href={query ? clearHref : createUrl} />}>
            {query ? 'Clear filters' : 'New suite'}
          </Button>
        </CollectionEmpty>
      ) : (
        <div className={queryPanelClass}>
          <Table scrollLabel="Module suites" className="min-w-0">
            <TableHeader>
              <TableRow>
                <TableHead>Suite</TableHead>
                <TableHead>Scenarios</TableHead>
                <TableHead className="w-12">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {suites.map(suite => {
                const scope = { module: module.id, suite: suite.id }
                return (
                  <TableRow key={suite.id}>
                    <TableCell className="whitespace-normal">
                      <Link className={rowLinkClass} href={authoringHref(projectId, scope)}>
                        {suite.name}
                      </Link>
                      {suite.description && <p className="text-sm text-muted-foreground">{suite.description}</p>}
                    </TableCell>
                    <TableCell className="tabular-nums">{suite.scenarioCount}</TableCell>
                    <TableCell>
                      <DropdownMenu modal={false}>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label={'Actions for ' + suite.name}
                            />
                          }
                        >
                          <MoreHorizontal aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              nativeButton={false}
                              render={<Link href={authoringHref(projectId, { ...scope, create: 'scenario' })} />}
                              aria-label={'Add scenario to ' + suite.name}
                            >
                              Add scenario
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              nativeButton={false}
                              render={
                                <Link
                                  href={withProjectScope(
                                    '/test-suites/modify/' + encodeURIComponent(suite.id),
                                    projectId,
                                  )}
                                />
                              }
                              aria-label={'Edit suite ' + suite.name}
                            >
                              Edit suite
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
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
  const suiteGroups = modules.filter(module => module.suites.length > 0)
  const suites = Object.fromEntries(suiteGroups.flatMap(module => module.suites.map(suite => [suite.id, suite.name])))
  const outcomes = [
    { value: 'PASSED', label: 'Passed' },
    { value: 'FAILED', label: 'Failed' },
    { value: 'not-run', label: 'Not run' },
  ]
  return (
    <form
      action="/authoring"
      className={entityToolbarClass + ' flex-1'}
      aria-label="Scenario filters"
      key={authoringHref(projectId, { ...selection, page: undefined, preview: undefined })}
    >
      <input type="hidden" name="project" value={projectId} />
      {selection.module && <input type="hidden" name="module" value={selection.module} />}
      <EntitySearchInput
        placeholder="Search scenarios"
        aria-label="Search scenarios"
        name="q"
        maxLength={256}
        defaultValue={selection.q ?? ''}
      />
      <div className="min-w-28 flex-1 sm:max-w-44">
        <label className="sr-only" htmlFor="authoring-suite-filter">
          Suite
        </label>
        <Select name="suite" items={suites} defaultValue={selection.suite ?? null}>
          <SelectTrigger id="authoring-suite-filter">
            <SelectValue placeholder="All suites" />
          </SelectTrigger>
          <SelectContent className="max-w-[min(24rem,calc(100vw-2rem))]">
            <SelectItem value={null}>All suites</SelectItem>
            {suiteGroups.map(module => (
              <SelectGroup key={module.id}>
                <SelectGroupLabel className="px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">
                  {module.label}
                </SelectGroupLabel>
                {module.suites.map(suite => (
                  <SelectItem key={suite.id} value={suite.id} className="break-words">
                    {suite.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-36 flex-1 sm:max-w-40">
        <label className="sr-only" htmlFor="authoring-outcome-filter">
          Last result
        </label>
        <Select name="outcome" items={outcomes} defaultValue={selection.outcome ?? null}>
          <SelectTrigger id="authoring-outcome-filter">
            <SelectValue placeholder="Any result" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={null}>Any result</SelectItem>
            {outcomes.map(outcome => (
              <SelectItem key={outcome.value} value={outcome.value}>
                {outcome.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
        className={cn(linkClass, { 'text-success': run.result === 'PASSED', 'text-danger': run.result === 'FAILED' })}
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

function CompactSuite({ suites }: { suites: AuthoringScenario['TestSuite'] }) {
  return (
    <p className="text-xs text-muted-foreground [@container_table_(min-width:28rem)]:hidden">
      {suites[0]?.name ?? 'Unassigned'}
      {suites.length > 1 && ` +${suites.length - 1}`}
    </p>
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
              <TableCell className="w-40 whitespace-normal [overflow-wrap:anywhere] [@container_table_(min-width:42rem)]:w-auto [@container_table_(min-width:42rem)]:min-w-48">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Link className={rowLinkClass} href={recordHref('/test-cases', row.id, projectId, back)}>
                    {row.title}
                  </Link>
                  {row.outsideJourneys && <Badge variant="outline">Not reviewed</Badge>}
                </div>
                <CompactSuite suites={row.TestSuite} />
                {!row._count.steps && <p className="text-xs text-muted-foreground">No steps yet</p>}
              </TableCell>
              <TableCell className="min-w-48">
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
              <TableCell className="whitespace-nowrap">
                <LastRun row={row} projectId={projectId} back={back} />
              </TableCell>
              <TableCell className="app-pinned-cell">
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

  if (selectedModule && selection.view === 'suites')
    return (
      <div className="space-y-4">
        <ModuleSuites module={selectedModule} projectId={projectId} query={selection.q ?? ''} />
      </div>
    )
  if (selectedModule && selection.view === 'locators')
    return (
      <div className="space-y-4">
        <ModuleLocators module={selectedModule} projectId={projectId} query={selection.q ?? ''} />
      </div>
    )

  const { rows, total, page, pages } = await listAuthoringScenarios(projectId, selection)
  const browse = { ...selection, create: undefined, page: page > 1 ? page : undefined }
  const preview = rows.find(row => row.id === selection.preview)
  const returnTo = authoringHref(projectId, browse)
  const drafts = suite || !selectedModule ? await listScenarioDrafts(projectId, suite?.id) : []
  const newScenarioHref = authoringHref(projectId, { ...browse, create: 'scenario' })
  const hasFilters = Boolean(selection.q || selection.outcome)
  const emptyAction = hasFilters
    ? { label: 'Clear filters', href: authoringHref(projectId, { module: selection.module, suite: selection.suite }) }
    : { label: 'New scenario', href: newScenarioHref }

  return (
    <div className="min-w-0 space-y-4">
      <EntityHeader
        context={selectedModule?.label ?? project.displayName}
        title={suite?.name ?? (selectedModule ? 'Test scenarios' : 'All scenarios')}
      >
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={scenarioDraftHref(projectId, 'new', suite?.id, selectedModule?.id)} />}
        >
          New guided draft
        </Button>
        <Button nativeButton={false} render={<Link href={newScenarioHref} />}>
          <Plus aria-hidden="true" /> New scenario
        </Button>
      </EntityHeader>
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
      {drafts.length > 0 && (
        <section aria-label="Scenario drafts" className="app-subtle-surface space-y-2 rounded-xl border p-3">
          <h2 className="font-semibold">Scenario drafts</h2>
          <ul className="space-y-1">
            {drafts.map(draft => (
              <li key={draft.id} className="flex flex-wrap items-center gap-2">
                <Link
                  className={linkClass + ' min-w-0 [overflow-wrap:anywhere]'}
                  href={scenarioDraftHref(projectId, draft.id)}
                >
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
      <div className={entityToolbarClass}>
        <ScenarioFilters projectId={projectId} selection={browse} modules={scope} />
        <EntityCount count={total} singular="scenario" />
      </div>
      <div className={preview ? 'grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]' : 'min-w-0'}>
        {rows.length > 0 ? (
          <div className={queryPanelClass}>
            <ScenarioTable rows={rows} projectId={projectId} selection={browse} />
          </div>
        ) : (
          <CollectionEmpty
            title={hasFilters ? 'No scenarios match this view' : 'No scenarios yet'}
            description={
              hasFilters ? 'Clear the filters to see more scenarios.' : 'Create a scenario to start testing.'
            }
            icon={hasFilters ? <FileSearch /> : <Files />}
          >
            {(hasFilters || !selection.create) && (
              <Button variant="outline" nativeButton={false} render={<Link href={emptyAction.href} />}>
                {emptyAction.label}
              </Button>
            )}
          </CollectionEmpty>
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
            <Link
              className={linkClass + ' block'}
              href={
                recordHref('/test-cases', preview.id, projectId, caseReturn(projectId, browse, preview.id)) +
                '&view=flow'
              }
            >
              View flow
            </Link>
          </aside>
        )}
      </div>
      {pages > 1 && (
        <nav aria-label="Scenario pages" className="flex flex-wrap items-center justify-end gap-3 text-sm">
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
      )}
    </div>
  )
}
