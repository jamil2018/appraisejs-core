import { Files, GitBranch, GitPullRequest, RefreshCw } from 'lucide-react'
import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { withProjectScope } from '@/lib/project-scope'
import { firstReferenceKey, type ScenarioReference } from '@/lib/repository-collaboration/scenario-thread'
import { readConflictedPaths, readLocalReviewWithExport } from '@/services/github-setup/local-code-review'
import { readHelperScenarioReview, type HelperReview } from '@/services/github-setup/scenario-helper-review'
import { scenarioReferences, type ScenarioReview } from '@/services/github-setup/scenario-review'
import { readPullCodeReview, readPullReviewScope } from '@/services/github-setup/pull-code-review'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { ReviewFiles } from './review-files'
import { PullWalkthrough, ScenarioWalkthrough } from './scenario-walkthrough'

const card = 'min-w-0 space-y-3 rounded-xl border border-border/60 bg-card/35 p-4 sm:p-5'
const path = '/collaboration/changes'
const link = 'app-focus rounded text-sm text-primary underline underline-offset-4'
const diffModeLink =
  'app-focus rounded-md px-2 py-1 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:bg-background aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-sm'

function DiffNavigation({ projectId, view }: { projectId: string; view: 'staged' | 'working' }) {
  const modeHref = (mode: string) => withProjectScope(path + '?view=' + mode, projectId)
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Diff view" className="inline-flex gap-0.5 rounded-lg border bg-muted/40 p-0.5">
          <Link
            className={diffModeLink}
            prefetch={false}
            href={modeHref('working')}
            aria-current={view === 'working' ? 'page' : undefined}
          >
            Working tree
          </Link>
          <Link
            className={diffModeLink}
            prefetch={false}
            href={modeHref('staged')}
            aria-current={view === 'staged' ? 'page' : undefined}
          >
            Staged
          </Link>
        </nav>
        <Button variant="ghost" size="sm" nativeButton={false} render={<a href={modeHref(view)} />}>
          <RefreshCw className="size-3.5" aria-hidden="true" /> Refresh changes
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {view === 'working'
          ? 'Unstaged and new files against the Git index.'
          : 'Staged changes against the current commit.'}
      </p>
    </>
  )
}

type ScenarioSelection = { group: boolean; revision?: unknown; scenario?: unknown; source?: unknown }
type Scenario = ScenarioReview['scenarios'][number]

function verifiedScenario(review: ScenarioReview | null, selection: ScenarioSelection) {
  if (!review || selection.revision !== review.revision) return
  return selection.scenario === undefined
    ? review.scenarios[0]
    : review.scenarios.find(scenario => scenario.id === selection.scenario)
}

function scenarioHref(projectId: string, view: string, review: ScenarioReview | null, selected: Scenario | undefined) {
  const params = new URLSearchParams({ view })
  if (review) appendScenario(params, review, selected)
  return withProjectScope(path + '?' + params, projectId)
}

function appendScenario(params: URLSearchParams, review: ScenarioReview, selected: Scenario | undefined) {
  params.set('snapshot', review.revision)
  if (selected) params.set('scenario', selected.id)
}

function ReviewGrouping({ href, scenario }: { href?: string; scenario: boolean }) {
  if (!href) return null
  return (
    <nav
      aria-label="Review grouping"
      className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border bg-muted/40 p-0.5"
    >
      <Link className={diffModeLink} href={href} prefetch={false} aria-current={!scenario ? 'page' : undefined}>
        By file
      </Link>
      <Link
        className={diffModeLink}
        href={href + '&group=scenario'}
        prefetch={false}
        aria-current={scenario ? 'page' : undefined}
      >
        By scenario
      </Link>
    </nav>
  )
}

type LocalView = 'staged' | 'working'

function restoredReference(review: ScenarioReview | null, scenario: Scenario | undefined, reference: unknown) {
  if (!review || !scenario || typeof reference !== 'string') return
  return scenarioReferences(review, scenario).find(item => firstReferenceKey(item) === reference)
}

function ReviewNotice({
  group,
  source,
  showing,
  matched,
}: {
  group: boolean
  source?: unknown
  showing: boolean
  matched: boolean
}) {
  const stale = source === undefined ? group && !showing : !matched
  if (stale)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        This scenario or code reference could not be verified for the current changes.
      </p>
    )
  return null
}

function WalkthroughChoice({
  visible,
  review,
  selected,
  focus,
  href,
  projectId,
  view,
  helper,
}: {
  visible: boolean
  review: ScenarioReview | null
  selected?: Scenario
  focus?: ScenarioReference
  href: string
  projectId: string
  view: LocalView
  helper?: HelperReview | null
}) {
  if (!visible || !review || !selected) return null
  return (
    <ScenarioWalkthrough
      review={review}
      selected={selected}
      rawHref={href}
      projectId={projectId}
      view={view}
      initial={focus}
      helper={helper}
    />
  )
}

function reviewHref(href: string, review: ScenarioReview | null, focus?: ScenarioReference) {
  if (!review) return
  return focus ? href + '&source=' + firstReferenceKey(focus) : href
}

export async function LocalCodeReview({
  project,
  view,
  selection,
}: {
  project: ActiveProjectContext
  view: LocalView
  selection: ScenarioSelection
}) {
  const observed = await readHelperScenarioReview(project, view).catch(() => null)
  const { snapshot, review, helper } = observed ?? {
    snapshot: (await readLocalReviewWithExport(project, view))?.snapshot,
    review: null,
    helper: null,
  }
  const selected = verifiedScenario(review, selection)
  const focus = restoredReference(review, selected, selection.source)
  const href = scenarioHref(project.id, view, review, selected)
  const groupedHref = reviewHref(href, review, focus)
  const walkthrough = WalkthroughChoice({
    visible: selection.group,
    review,
    selected,
    focus,
    href,
    projectId: project.id,
    view,
    helper,
  })
  return (
    <section className={card} aria-labelledby="local-code-review">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 id="local-code-review" className="flex items-center gap-2 font-semibold">
          <Files className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> Local code review
        </h2>
        {snapshot && (
          <p className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
            <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="[overflow-wrap:anywhere]">{snapshot.branch ?? 'Detached HEAD'}</span>
            <span className="shrink-0">
              · {snapshot.files.length} {snapshot.files.length === 1 ? 'reviewable file' : 'reviewable files'}
            </span>
          </p>
        )}
      </div>
      <DiffNavigation projectId={project.id} view={view} />
      <ReviewGrouping href={groupedHref} scenario={Boolean(walkthrough)} />
      <ReviewNotice
        group={selection.group}
        source={selection.source}
        showing={Boolean(walkthrough)}
        matched={Boolean(focus)}
      />
      {view === 'working' && <ConflictedFiles project={project} />}
      {walkthrough ?? <RawLocalDiff projectId={project.id} view={view} snapshot={snapshot} focus={focus} />}
    </section>
  )
}

const maximumListedPaths = 5

function pathList(paths: string[]) {
  const more = paths.length - maximumListedPaths
  return paths.slice(0, maximumListedPaths).join(', ') + (more > 0 ? ` and ${more} more` : '')
}

async function ConflictedFiles({ project }: { project: ActiveProjectContext }) {
  const conflicted = await readConflictedPaths(project)
  if (!conflicted.length) return null
  return (
    <p role="alert" className="text-sm [overflow-wrap:anywhere]">
      Git has an unresolved conflict in {pathList(conflicted)}. AppraiseJS does not merge application code. Resolve it
      in your editor, stage the result with git add, then refresh changes.
    </p>
  )
}

function RawLocalDiff({
  projectId,
  view,
  snapshot,
  focus,
}: {
  projectId: string
  view: 'staged' | 'working'
  snapshot?: NonNullable<Awaited<ReturnType<typeof readLocalReviewWithExport>>>['snapshot']
  focus?: ScenarioReference
}) {
  if (!snapshot)
    return (
      <p role="status" className="text-sm">
        This preview needs a supported local Git checkout with a committed base. Verify the checkout in{' '}
        <Link className={link} prefetch={false} href={withProjectScope('/collaboration/repository', projectId)}>
          Repository
        </Link>
        , then refresh changes.
      </p>
    )
  return (
    <>
      <details className="text-xs text-muted-foreground">
        <summary className="app-focus cursor-pointer">Review tools</summary>
        <p className="mt-2">Agent review for Git diffs is unavailable. Select a changed line to add local feedback.</p>
      </details>
      <ReviewFiles
        projectId={projectId}
        selection={view}
        snapshot={snapshot}
        focus={focus}
        chatHref={withProjectScope(
          '/conversations/new?' + new URLSearchParams({ review: view, revision: snapshot.revision }),
          projectId,
        )}
      />
    </>
  )
}

export async function OpenPullReview({ project }: { project: ActiveProjectContext }) {
  const binding = await readPullReviewScope(project)
  return (
    <section className={card} aria-labelledby="open-pull-review">
      <h2 id="open-pull-review" className="flex items-center gap-2 font-semibold">
        <GitPullRequest className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> GitHub pull request
      </h2>
      {binding ? (
        <form action={path} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="project" value={project.id} />
          <input type="hidden" name="pullScope" value={binding} />
          <div className="min-w-0 space-y-1">
            <Label htmlFor="review-pull">Pull request number</Label>
            <Input id="review-pull" name="pr" inputMode="numeric" pattern="[1-9][0-9]{0,9}" required className="w-40" />
          </div>
          <Button type="submit" variant="outline">
            Open pull request
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">
            GitHub pull request review needs a verified repository connection.
          </p>
          <Link className={link} prefetch={false} href={withProjectScope('/collaboration/repository', project.id)}>
            Verify the GitHub connection
          </Link>
        </div>
      )}
    </section>
  )
}

const recovery = {
  unconnected: 'Connect this project’s repository to open a GitHub pull request.',
  recheck: 'Recheck the saved GitHub connection for this checkout.',
  'out-of-scope': 'This review requires a pull request from the connected repository into its saved base branch.',
  stale: 'The pull request or repository connection changed. Choose a pull request again from Changes.',
  unavailable: 'This pull request could not be verified. Check the number, GitHub session and repository read access.',
}

type PullObservation = Extract<Awaited<ReturnType<typeof readPullCodeReview>>, { state: 'observed' }>

function checkedPullHref(projectId: string, selection: { number: unknown; scope: unknown }) {
  const { number, scope } = selection
  const query =
    typeof number === 'string' && typeof scope === 'string'
      ? '?' + new URLSearchParams({ pr: number, pullScope: scope })
      : ''
  return withProjectScope(path + query, projectId)
}

function HeadChecks({ checks }: Pick<PullObservation, 'checks'>) {
  const empty = checks
    ? 'No check runs were reported for this HEAD.'
    : 'Check runs could not be verified for this HEAD.'
  return (
    <details className="rounded-md border p-3 text-sm">
      <summary className="app-focus cursor-pointer font-medium">Check runs for this PR head</summary>
      <p className="mt-2">See GitHub for required checks and merge readiness.</p>
      {checks?.length ? (
        <ul className="divide-y">
          {checks.map(check => (
            <li className="py-2 [overflow-wrap:anywhere]" key={check.id}>
              {check.name} · {check.status}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2">{empty}</p>
      )}
    </details>
  )
}

function PullComments({ notes, notesComplete }: Pick<PullObservation, 'notes' | 'notesComplete'>) {
  return (
    <details className="rounded-md border p-3 text-sm">
      <summary className="app-focus cursor-pointer font-medium">Comments</summary>
      {!notesComplete && <p className="mt-2">Some comments could not be read.</p>}
      {notesComplete && notes.length === 0 && <p className="mt-2">No comments.</p>}
      <ul className="divide-y">
        {notes.map(note => (
          <li key={note.key} className="space-y-1 py-2 [overflow-wrap:anywhere]">
            <p className="font-medium">{note.login}</p>
            {note.anchor && <p className="text-muted-foreground">{note.anchor}</p>}
            <p className="whitespace-pre-wrap">{note.body}</p>
          </li>
        ))}
      </ul>
    </details>
  )
}

function pullGrouping(href: string, review: ScenarioReview | null, grouping: ScenarioSelection) {
  if (!review) return {}
  const selected = verifiedScenario(review, grouping)
  const query = new URLSearchParams()
  appendScenario(query, review, selected)
  const rawHref = href + '&' + query
  const walkthrough = grouping.group && selected ? { review, selected, rawHref } : undefined
  return { rawHref, walkthrough }
}

function PullFacts({
  status,
  projectId,
  grouping,
  href,
}: {
  status: PullObservation
  projectId: string
  grouping: ScenarioSelection
  href: string
}) {
  const { rawHref, walkthrough } = pullGrouping(href, status.scenarios, grouping)
  return (
    <>
      <p className="text-sm [overflow-wrap:anywhere]">
        {status.repository} · #{status.number} · <span className="capitalize">{status.pullState}</span>
      </p>
      <h3 className="text-base font-medium [overflow-wrap:anywhere]">{status.title}</h3>
      {status.summary && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{status.summary}</p>}
      <ReviewGrouping href={rawHref} scenario={Boolean(walkthrough)} />
      <ReviewNotice group={grouping.group} showing={Boolean(walkthrough)} matched={Boolean(walkthrough)} />
      {walkthrough ? (
        <PullWalkthrough {...walkthrough} />
      ) : (
        <ReviewFiles projectId={projectId} selection={'pull:' + status.number} snapshot={status.snapshot} />
      )}
      {!status.fileListVerified && (
        <p role="status" className="text-sm">
          The complete changed-file list could not be verified for this pull request.
        </p>
      )}
      <PullComments notes={status.notes} notesComplete={status.notesComplete} />
      <HeadChecks checks={status.checks} />
    </>
  )
}

function PullLinks({
  status,
  projectId,
  href,
}: {
  status: Awaited<ReturnType<typeof readPullCodeReview>>
  projectId: string
  href: string
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {status.state === 'stale' ? (
        <Link className={link} prefetch={false} href={withProjectScope(path, projectId)}>
          Choose a pull request
        </Link>
      ) : (
        <a className={link} href={href}>
          Refresh pull request
        </a>
      )}
      {status.state === 'observed' ? (
        <a className={link} href={'https://github.com/' + status.repository + '/pull/' + status.number}>
          Open on GitHub
        </a>
      ) : (
        <Link className={link} href={withProjectScope('/collaboration/repository', projectId)}>
          Open Repository
        </Link>
      )}
    </div>
  )
}

export async function HostedCodeReview({
  project,
  grouping,
  selection,
}: {
  project: ActiveProjectContext
  selection: { number: unknown; scope: unknown }
  grouping: ScenarioSelection
}) {
  const status = await readPullCodeReview(project, selection)
  return (
    <section className="app-surface min-w-0 space-y-3 rounded-xl p-4" aria-labelledby="hosted-code-review">
      <h2 id="hosted-code-review" className="font-semibold">
        GitHub pull request
      </h2>
      {status.state === 'observed' ? (
        <PullFacts
          projectId={project.id}
          status={status}
          grouping={grouping}
          href={checkedPullHref(project.id, selection)}
        />
      ) : (
        <p role="status" className="text-sm">
          {recovery[status.state]}
        </p>
      )}
      <PullLinks status={status} projectId={project.id} href={checkedPullHref(project.id, selection)} />
    </section>
  )
}
