import Link from 'next/link'
import { z } from 'zod'

import PageHeader from '@/components/typography/page-header'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import {
  savedProposalsPath,
  savedScenarioProposalId,
  type SavedScenarioProposalPayload,
} from '@/lib/repository-collaboration/saved-scenario-proposal'
import { referenceLabel, type ScenarioNote } from '@/lib/repository-collaboration/scenario-thread'
import { readSavedScenarioRunHistory } from '@/services/github-setup/saved-scenario-run-history'
import {
  readSavedScenarioProposal,
  recentSavedScenarioProposals,
} from '@/services/github-setup/saved-scenario-proposal-service'

import { DiffCode, DiffReplacement, DiffScroll, diffGutter, diffRow } from '../../diff-line'
import { SavedReviewList } from '../../saved-review-list'

const query = z
  .object({
    project: z.string().min(1).max(200),
    by: z.enum(['scenario', 'file']).optional(),
    note: savedScenarioProposalId.optional(),
  })
  .strict()
type View = NonNullable<z.infer<typeof query>['by']>
type OpenLink = (view: View, note?: string, anchor?: string) => string
const link = 'app-focus rounded text-primary underline-offset-4 hover:underline'
const card = 'app-surface min-w-0 space-y-2 rounded-lg border p-3'

function Unavailable({ project }: { project?: string }) {
  return (
    <div className="mx-auto max-w-3xl space-y-2">
      <PageHeader>Saved proposal</PageHeader>
      <p role="status">
        This saved proposal or feedback is unavailable for this project. Proposals from earlier previews can be
        recreated in Changes.
      </p>
      <Link
        className={link + ' inline-flex min-h-11 items-center text-sm'}
        href={project ? withProjectScope('/collaboration/changes', project) : '/collaboration/changes'}
        prefetch={false}
      >
        Back to Changes
      </Link>
    </div>
  )
}

type RunHistory = Awaited<ReturnType<typeof readSavedScenarioRunHistory>>

function ReviewEvidence({
  ancestry,
  scope,
  portableRevisions,
  history,
}: Pick<SavedScenarioProposalPayload, 'ancestry' | 'scope' | 'portableRevisions'> & { history: RunHistory }) {
  return (
    <details className="min-w-0 border-t text-sm">
      <summary className="app-focus min-h-11 cursor-pointer py-3 font-medium">Snapshot and run evidence</summary>
      <div className="space-y-3 pb-3 [overflow-wrap:anywhere]">
        <section aria-label="Saved proposal">
          <h2 className="font-semibold">Saved proposal</h2>
          <p className="text-muted-foreground">
            No verified run is linked to this proposal. Awaiting independent review. The proposal has not been applied.
          </p>
        </section>
        <section aria-label="Approved snapshot">
          <h2 className="font-semibold">Approved snapshot</h2>
          <p className="text-muted-foreground">No run linked to this exact snapshot.</p>
          <dl className="mt-1 text-xs text-muted-foreground">
            <dt>Git head</dt>
            <dd>{ancestry.head}</dd>
            <dt>Checkout snapshot</dt>
            <dd>{ancestry.gitSnapshot}</dd>
            <dt>Approved review</dt>
            <dd>{scope.revision}</dd>
            <dt>Scenario</dt>
            <dd>
              {scope.scenarioId} · {scope.view === 'staged' ? 'Staged' : 'Working tree'}
            </dd>
          </dl>
        </section>
        <section aria-label="Portable revision evidence">
          <h2 className="font-semibold">Portable revision evidence</h2>
          <p className="text-muted-foreground">
            Running from review requires an isolated local runner that can verify these exact scripts. No such runner is
            available.
          </p>
          <details className="mt-1 text-xs">
            <summary className="app-focus min-h-11 cursor-pointer py-3">Script and plan fingerprints</summary>
            <dl className="space-y-1 text-muted-foreground">
              <dt>Approved script</dt>
              <dd>
                <code>{portableRevisions.approved.sourceHash}</code>
              </dd>
              <dt>Approved plan</dt>
              <dd>
                <code>{portableRevisions.approved.planHash}</code>
              </dd>
              <dt>Proposed script</dt>
              <dd>
                <code>{portableRevisions.proposal.sourceHash}</code>
              </dd>
              <dt>Proposed plan</dt>
              <dd>
                <code>{portableRevisions.proposal.planHash}</code>
              </dd>
            </dl>
          </details>
        </section>
        {history && (
          <section aria-label="Scenario history">
            <h2 className="font-semibold">Scenario history</h2>
            <p className="text-muted-foreground">
              A verified managed {history.target === 'playwright' ? 'Playwright' : 'Selenium'} run used a different
              artifact for this approved scenario revision.
            </p>
            <Link href={history.href} prefetch={false} className={link + ' inline-flex min-h-11 items-center'}>
              Open historical report
            </Link>
          </section>
        )}
      </div>
    </details>
  )
}

function FeedbackList({
  payload,
  selected,
  view,
  open,
}: {
  payload: SavedScenarioProposalPayload
  selected: ScenarioNote
  view: View
  open: OpenLink
}) {
  return (
    <section aria-label="Feedback" className="min-w-0 space-y-2">
      <h2 className="font-semibold">Feedback</h2>
      <ul className="space-y-2">
        {payload.notes.map(note => (
          <li key={note.id} className={card}>
            <Link
              className={link + ' block text-sm font-medium [overflow-wrap:anywhere]'}
              aria-current={selected.id === note.id ? 'true' : undefined}
              href={open(view, note.id)}
              prefetch={false}
            >
              {note.text}
            </Link>
            <p className="text-xs text-muted-foreground">
              {payload.addressed === note.id ? 'Addressed in proposal' : 'Open'}
            </p>
            {note.source && (
              <Link
                className={link + ' inline-flex min-h-11 items-center text-xs'}
                prefetch={false}
                href={open('file', note.id, '#saved-source')}
              >
                Open original line {note.source.anchor.line}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function FullDiff({ payload }: { payload: SavedScenarioProposalPayload }) {
  return (
    <details className="min-w-0">
      <summary className="app-focus min-h-11 cursor-pointer py-2 text-sm">Full generated diff</summary>
      <p className="text-xs [overflow-wrap:anywhere]">{payload.proposal.path}</p>
      <ul className="space-y-2">
        {payload.proposal.changes.map(change => (
          <li key={change.line}>
            <p className="text-xs text-muted-foreground">
              Line {change.line} · {change.kind === 'metadata' ? 'Generated plan hash' : 'Changed assertion'}
            </p>
            {change.kind === 'metadata' && (
              <p className="text-xs text-muted-foreground">
                PASSED initializes the generated report. The proposal has no run result.
              </p>
            )}
            <DiffReplacement path={payload.proposal.path} {...change} />
          </li>
        ))}
      </ul>
    </details>
  )
}

function SavedSource({
  payload,
  note,
  view,
}: {
  payload: SavedScenarioProposalPayload
  note: ScenarioNote
  view: View
}) {
  const evidence = payload.evidence.find(item => item.note === note.id)
  const changes = payload.proposal.changes.filter(item => item.kind === 'assertion')
  const addressed = payload.addressed === note.id
  return (
    <section aria-label="Selected feedback source" className={card}>
      <h2 className="font-semibold">{view === 'file' ? 'Exact saved file' : 'Proposed change'}</h2>
      {changes.map(change => (
        <div key={change.line} className="space-y-1">
          <p className="text-sm font-medium">Proposed replacement · line {change.line}</p>
          <DiffReplacement path={payload.proposal.path} {...change} />
        </div>
      ))}
      {view === 'file' && <FullDiff payload={payload} />}
      <div id="saved-source" className="scroll-mt-16 space-y-2 border-t pt-2">
        <h3 className="text-sm font-medium">Selected comment</h3>
        <p className="text-sm [overflow-wrap:anywhere]">{note.text}</p>
        <p className="text-xs text-muted-foreground">
          {addressed
            ? 'Addressed in proposal. Awaiting independent review.'
            : 'Open · No change was linked to this feedback.'}
        </p>
        {note.source && evidence && (
          <>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              Original · {referenceLabel(note.source)}
            </p>
            <div className="min-w-0 overflow-hidden rounded-md border">
              <DiffScroll label="Original lines" compact>
                <ol className="grid w-max min-w-full">
                  {evidence.lines.map(line => (
                    <li className={diffRow(' ')} key={line.line}>
                      <span className={diffGutter}>{line.line}</span>
                      <DiffCode path={note.source?.path ?? ''} mark=" " text={line.text} />
                    </li>
                  ))}
                </ol>
              </DiffScroll>
            </div>
          </>
        )}
      </div>
    </section>
  )
}

export default async function SavedProposalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const route = savedScenarioProposalId.safeParse((await params).id)
  const selection = query.safeParse(await searchParams)
  if (!route.success || !selection.success) return <Unavailable />
  const { project: projectId, by: requestedView, note } = selection.data
  const project = await requireActiveProject(projectId).catch(() => null)
  if (project?.id !== projectId) return <Unavailable />
  const saved = await readSavedScenarioProposal(project.id, route.data).catch(() => null)
  if (!saved) return <Unavailable project={project.id} />
  const resume = withProjectScope(savedProposalsPath + '/' + saved.id, project.id)
  if (!requestedView && !note) {
    const recent = await recentSavedScenarioProposals(project.id).catch(() => [])
    return <SavedReviewList entries={[saved, ...recent.filter(item => item.id !== saved.id).slice(0, 7)]} />
  }
  const by = requestedView ?? 'scenario'
  const { payload } = saved
  const selected = note ? payload.notes.find(item => item.id === note) : payload.notes[0]
  if (!selected) return <Unavailable project={project.id} />
  const history = await readSavedScenarioRunHistory({
    targetProjectId: project.id,
    scenarioRevisionId: payload.scope.scenarioId,
  }).catch(() => null)
  const open: OpenLink = (view, current = selected.id, anchor = '') =>
    savedProposalsPath +
    '/' +
    saved.id +
    '?' +
    new URLSearchParams({ project: project.id, by: view, note: current }) +
    anchor

  return (
    <div className="min-w-0 max-w-5xl space-y-4" data-saved-proposal={saved.id}>
      <Link className={link + ' inline-flex min-h-11 items-center text-sm'} href={resume} prefetch={false}>
        Back to saved reviews
      </Link>
      <PageHeader className="[overflow-wrap:anywhere]">{payload.title}</PageHeader>
      <p className="text-sm text-muted-foreground">Saved proposal · Not applied · No verified run linked</p>
      <nav aria-label="Review view" className="flex min-w-0 flex-wrap gap-2">
        {(['scenario', 'file'] as const).map(view => (
          <Link
            key={view}
            aria-current={by === view ? 'page' : undefined}
            className={link + ' inline-flex min-h-11 items-center border px-3 text-sm aria-[current=page]:bg-muted'}
            href={open(view)}
            prefetch={false}
          >
            By {view}
          </Link>
        ))}
      </nav>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <FeedbackList payload={payload} selected={selected} view={by} open={open} />
        <SavedSource payload={payload} note={selected} view={by} />
      </div>
      <ReviewEvidence
        ancestry={payload.ancestry}
        scope={payload.scope}
        portableRevisions={payload.portableRevisions}
        history={history}
      />
    </div>
  )
}
