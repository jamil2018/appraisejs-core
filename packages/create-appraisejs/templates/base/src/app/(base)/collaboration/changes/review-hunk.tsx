'use client'

import { useState } from 'react'

import {
  readReviewHunk,
  reviewFeedbackKey,
  reviewLineLabel,
  sameReviewLine,
  type ReviewLineAnchor,
} from '@/lib/repository-collaboration/review-lines'

import { DiffCode, DiffScroll, diffGutter, diffGutterButton, diffRow } from './diff-line'

type HunkProps = {
  patch: string
  path: string
  file: number
  hunk: number
  notes: Readonly<Record<string, string>>
  save: (key: string, value: string) => void
  chatHref?: string
  anchor?: ReviewLineAnchor
}

type DiffLines = ReturnType<typeof readReviewHunk>['lines']

function DiffRows({
  lines,
  path,
  active,
  choose,
}: {
  lines: DiffLines
  path: string
  active?: ReviewLineAnchor
  choose: (line: ReviewLineAnchor) => void
}) {
  return (
    <DiffScroll label="Unified diff">
      <pre className="grid w-max min-w-full" aria-label={'Diff for ' + path}>
        {lines.map((row, index) => (
          <DiffRow key={index} row={row} path={path} active={active} choose={choose} />
        ))}
      </pre>
    </DiffScroll>
  )
}

function isSelected(row: DiffLines[number], active?: ReviewLineAnchor) {
  return Boolean(row.anchor && active && sameReviewLine(row.anchor, active))
}

function DiffRow({
  row,
  path,
  active,
  choose,
}: {
  row: DiffLines[number]
  path: string
  active?: ReviewLineAnchor
  choose: (line: ReviewLineAnchor) => void
}) {
  const anchor = row.anchor
  const mark = anchor ? (anchor.side === 'new' ? '+' : '-') : ' '
  // Unparsed hunks and special Git diagnostic lines keep their complete original text.
  const text = anchor || row.contextLine !== undefined ? row.text.slice(1) : row.text
  return (
    <span className={diffRow(mark)}>
      {anchor ? (
        <button
          type="button"
          className={diffGutterButton + ' aria-expanded:bg-foreground/10 aria-expanded:text-foreground'}
          aria-label={reviewLineLabel(anchor)}
          aria-expanded={isSelected(row, active)}
          onClick={() => choose(anchor)}
        >
          {anchor.line}
        </button>
      ) : (
        <span className={diffGutter}>{row.contextLine}</span>
      )}
      <DiffCode path={path} mark={mark} text={text} />
    </span>
  )
}

function focusLineNote(element: HTMLTextAreaElement | null) {
  element?.focus()
}

function FeedbackEditor({
  label,
  value,
  update,
  href,
  linkLabel,
  focus,
}: {
  label: string
  value: string
  update: (value: string) => void
  href?: string
  linkLabel: string
  focus: boolean
}) {
  return (
    <div className="space-y-2 px-2 pb-2 text-xs">
      <label className="block space-y-1">
        <span>{label}</span>
        <textarea
          ref={focus ? focusLineNote : undefined}
          className="app-focus block w-full min-w-0 resize-y rounded-md border bg-background p-2 text-sm"
          maxLength={1000}
          rows={2}
          value={value}
          onChange={event => update(event.target.value)}
        />
      </label>
      {href && (
        <a className="app-focus inline-block text-sm text-primary underline" href={href}>
          {linkLabel}
        </a>
      )}
    </div>
  )
}

function hunkHref(props: HunkProps) {
  if (props.chatHref)
    return props.chatHref + '&' + new URLSearchParams({ file: String(props.file), hunk: String(props.hunk) })
}

function feedbackHref(props: HunkProps, anchor?: ReviewLineAnchor) {
  const href = hunkHref(props)
  if (href && anchor) return href + '&' + new URLSearchParams({ side: anchor.side, line: String(anchor.line) })
  return href
}

function HunkNote({ props, header, anchor }: { props: HunkProps; header: string; anchor?: ReviewLineAnchor }) {
  const key = reviewFeedbackKey(props.file, props.hunk, anchor)
  const label = anchor ? 'Line feedback for ' + reviewLineLabel(anchor) : 'Draft feedback for ' + header
  return (
    <FeedbackEditor
      label={label}
      value={props.notes[key] ?? ''}
      update={value => props.save(key, value)}
      href={feedbackHref(props, anchor)}
      linkLabel={anchor ? 'Open line note in Chat' : 'Open review chat'}
      focus={Boolean(anchor)}
    />
  )
}

export function ReviewHunk(props: HunkProps) {
  const { header, lines } = readReviewHunk(props.patch)
  const [active, setActive] = useState<ReviewLineAnchor | undefined>(props.anchor)
  function choose(line: ReviewLineAnchor) {
    setActive(previous => (previous && sameReviewLine(previous, line) ? undefined : line))
  }
  return (
    <div className="mt-3 min-w-0 rounded-md border">
      <p className="border-b bg-muted/30 px-2 py-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {header}
      </p>
      <DiffRows lines={lines} path={props.path} active={active} choose={choose} />
      {active && (
        <div className="border-t pt-2">
          <HunkNote
            key={reviewFeedbackKey(props.file, props.hunk, active)}
            props={props}
            header={header}
            anchor={active}
          />
        </div>
      )}
      <details className="border-t">
        <summary className="app-focus cursor-pointer px-2 py-2 text-xs text-muted-foreground">Hunk feedback</summary>
        <HunkNote props={props} header={header} />
      </details>
    </div>
  )
}
