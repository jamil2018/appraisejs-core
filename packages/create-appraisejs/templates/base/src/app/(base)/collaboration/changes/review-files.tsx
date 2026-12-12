'use client'

import { Checkbox, type CheckedState } from '@/components/ui/checkbox'
import { useReviewDraft, type ReviewDraft } from '@/lib/repository-collaboration/review-drafts'
import type { ScenarioReference } from '@/lib/repository-collaboration/scenario-thread'
import type { ReviewFile, ReviewSnapshot } from '@/lib/repository-collaboration/review-text'

import { ReviewHunk } from './review-hunk'

function RevisionDetails({ snapshot }: { snapshot: ReviewSnapshot }) {
  const facts = { Base: snapshot.base, Branch: snapshot.branch ?? 'Detached HEAD', HEAD: snapshot.head }
  return (
    <details className="text-sm">
      <summary className="app-focus cursor-pointer text-muted-foreground">Revision details</summary>
      <dl className="mt-2 grid min-w-0 gap-1 sm:grid-cols-[auto_1fr] sm:gap-x-4">
        {Object.entries(facts).map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="[overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function OmittedPaths({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {count} {count === 1 ? 'path omitted' : 'paths omitted'} from the bounded preview.
    </p>
  )
}

function PreviewAvailability({
  files,
  omitted,
  workingTree,
}: Pick<ReviewSnapshot, 'files' | 'omitted'> & { workingTree: boolean }) {
  const empty = omitted > 0 ? 'No reviewable file preview is available.' : 'No changed files in this view.'
  return (
    <>
      <OmittedPaths count={omitted} />
      {files.length === 0 && (
        <p role="status" className="text-sm">
          {empty}
          {workingTree && ' If you already staged your changes, open Staged.'}
        </p>
      )}
    </>
  )
}

function FilePreview({
  file,
  index,
  draft,
  save,
  chatHref,
  focus,
}: {
  file: ReviewFile
  index: number
  draft: ReviewDraft
  save: (next: ReviewDraft) => void
  chatHref?: string
  focus?: ScenarioReference
}) {
  const viewed = draft.viewed.includes(file.path)
  function mark(checked: CheckedState) {
    const paths = checked === true ? [...draft.viewed, file.path] : draft.viewed.filter(path => path !== file.path)
    save({ ...draft, viewed: paths })
  }
  return (
    <details open={Boolean(focus) || undefined} className="min-w-0 p-3">
      <summary className="app-focus cursor-pointer text-sm font-medium [overflow-wrap:anywhere]">
        {file.path}{' '}
        <span className="font-normal capitalize text-muted-foreground">
          · {file.state}
          {viewed && ' · Viewed'}
        </span>
      </summary>
      <label className="mt-3 inline-flex items-center gap-2 text-sm">
        <Checkbox checked={viewed} onCheckedChange={mark} /> Mark as viewed
      </label>
      <FileHunks file={file} index={index} draft={draft} save={save} chatHref={chatHref} focus={focus} />
    </details>
  )
}

function FileHunks({ file, index, draft, save, chatHref, focus }: Parameters<typeof FilePreview>[0]) {
  if (!file.hunks.length)
    return <p className="mt-2 text-sm text-muted-foreground">Text diff unavailable for this file.</p>
  return file.hunks.map((patch, hunk) => (
    <ReviewHunk
      key={hunk}
      patch={patch}
      path={file.path}
      file={index}
      hunk={hunk}
      notes={draft.notes}
      save={(key, text) => save({ ...draft, notes: { ...draft.notes, [key]: text } })}
      chatHref={chatHref}
      anchor={focus?.hunk === hunk ? focus.anchor : undefined}
    />
  ))
}

export function ReviewFiles({
  projectId,
  selection,
  snapshot,
  chatHref,
  focus,
}: {
  projectId: string
  selection: string
  snapshot: ReviewSnapshot
  chatHref?: string
  focus?: ScenarioReference
}) {
  const { draft, stale, save } = useReviewDraft(projectId, selection, snapshot.revision)
  return (
    <div className="min-w-0 space-y-3">
      <RevisionDetails snapshot={snapshot} />
      {stale && (
        <p role="status" className="text-sm">
          Revision changed. Earlier viewed marks and draft feedback are saved with their original snapshot.
        </p>
      )}
      <PreviewAvailability files={snapshot.files} omitted={snapshot.omitted} workingTree={selection === 'working'} />
      <div className="min-w-0 divide-y rounded-lg border">
        {snapshot.files.map((file, index) => (
          <FilePreview
            key={snapshot.revision + ':' + file.path + ':' + (focus?.anchor.line ?? '')}
            file={file}
            index={index}
            draft={draft}
            save={save}
            chatHref={chatHref}
            focus={focus?.file === index ? focus : undefined}
          />
        ))}
      </div>
    </div>
  )
}
