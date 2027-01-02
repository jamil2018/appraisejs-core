'use client'

import { useMemo, useState } from 'react'
import { ChevronRight, FileCode2, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { changedLines, splitLines, type DiffLine } from '@/lib/repository-collaboration/line-diff'
import type { PublicationReview, ReviewFile, ReviewItem } from '@/services/automation-repository/types'
import { DiffScroll, DiffCode, diffRow } from './diff-line'

const status = { add: 'Added', remove: 'Removed', update: 'Updated' }
const tone = { add: 'text-success', remove: 'text-danger', update: 'text-primary' }
const kinds: Record<string, string> = {
  'test-case': 'Test',
  'test-suite': 'Suite',
  module: 'Module',
  locator: 'Locator',
  'locator-group': 'Locator group',
  template: 'Template',
  tag: 'Tag',
  'environment-reference': 'Environment',
}
const grid = 'grid grid-cols-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]'

function Comparison({ item, open }: { item: ReviewItem; open: (path: string) => void }) {
  const [all, setAll] = useState(false)
  const fields = item.fields.length
    ? item.fields
    : [
        {
          label: '',
          before: item.operation === 'add' ? '' : item.title,
          after: item.operation === 'remove' ? '' : item.title,
        },
      ]
  return (
    <div className={grid + ' items-start text-sm'}>
      <div className="col-span-2 min-w-0 px-4 py-3 sm:col-span-1">
        <div className="flex items-center gap-2 text-xs">
          <span className={tone[item.operation]}>{status[item.operation]}</span>
          <span className="text-muted-foreground">{kinds[item.kind] ?? item.kind}</span>
        </div>
        <button
          className="app-focus mt-1 cursor-pointer rounded text-left font-medium [overflow-wrap:anywhere] hover:text-primary hover:underline"
          onClick={() => open(item.paths[0])}
          title="View changes in file"
        >
          {item.title}
        </button>
      </div>
      <div className="col-span-2 min-w-0 py-2 text-xs">
        {fields.slice(0, all ? undefined : 3).map(({ label, before, after }, i) => (
          <div key={i} className="grid grid-cols-2 gap-y-1 py-1">
            {label && <span className="col-span-2 px-4 font-medium text-muted-foreground">{label}</span>}
            {[before, after].map((value, index) => (
              <div
                key={index}
                className={
                  'min-w-0 whitespace-pre-wrap px-4 py-0.5 leading-5 [overflow-wrap:anywhere] ' +
                  (!value ? 'text-muted-foreground' : index ? 'text-success' : 'text-danger')
                }
              >
                <span className="mr-1 select-none font-mono" aria-hidden="true">
                  {!value ? '' : index ? '+' : '−'}
                </span>
                {value || '—'}
              </div>
            ))}
          </div>
        ))}
        {fields.length > 3 && (
          <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
            {all ? 'Show less' : 'Show ' + (fields.length - 3) + ' more'}
          </Button>
        )}
      </div>
    </div>
  )
}

function compareLines(file: ReviewFile) {
  const before = file.before ?? '',
    after = file.content ?? ''
  if (before.length + after.length > 300000) return null
  const a = splitLines(before),
    b = splitLines(after)
  if (
    a.length + b.length > 3000 ||
    a.length * b.length > 2_000_000 ||
    (file.operation !== 'add' && file.before === undefined)
  )
    return null
  const lines = changedLines(a, b)
  return {
    added: lines.filter(l => l.kind === '+').length,
    removed: lines.filter(l => l.kind === '-').length,
    lines: lines.filter(
      (line, i) => line.kind !== ' ' || lines.slice(Math.max(0, i - 3), i + 4).some(row => row.kind !== ' '),
    ),
  }
}

function Hunk({ path, lines }: { path: string; lines: DiffLine[] }) {
  return (
    <DiffScroll label={path}>
      <ol className="grid w-max min-w-full [--diff-gutter:5.5rem]">
        {lines.map(({ kind, a, b, text }, i) => {
          const start = !i || a > lines[i - 1].a + 1 || b > lines[i - 1].b + 1
          return (
            <li key={i}>
              {start && (
                <div className="bg-selection-surface/60 px-3 py-1.5 text-muted-foreground">
                  @@ -{a + 1} +{b + 1} @@
                </div>
              )}
              <div className={diffRow(kind)}>
                <span className="sticky left-0 z-[1] grid w-[var(--diff-gutter)] shrink-0 select-none grid-cols-2 border-r bg-card py-1 text-right text-[11px] tabular-nums text-muted-foreground">
                  <span className="pr-2">{kind !== '+' && a + 1}</span>
                  <span className="pr-2">{kind !== '-' && b + 1}</span>
                </span>
                <DiffCode mark={kind} path={path} text={text.replace(/\n$/, '')} />
              </div>
            </li>
          )
        })}
      </ol>
    </DiffScroll>
  )
}

function FileDiff({
  file,
  id,
  expanded,
  toggle,
}: {
  file: ReviewFile
  id: string
  expanded: boolean
  toggle: () => void
}) {
  const [full, setFull] = useState(false)
  const diff = useMemo(() => compareLines(file), [file])
  const text = file.content ?? file.before
  return (
    <section id={id} className="min-w-0 scroll-mt-4 overflow-hidden rounded-xl border">
      <div className="flex items-center gap-2 bg-muted/40 px-3 py-2">
        <button
          aria-expanded={expanded}
          onClick={toggle}
          className="app-focus flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-1 text-left"
        >
          <ChevronRight className={'size-4 shrink-0 transition-transform ' + (expanded ? 'rotate-90' : '')} />
          <FileCode2 className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          <code className="break-all text-xs">{file.path}</code>
        </button>
        <span className={'hidden text-xs sm:inline ' + tone[file.operation]}>{status[file.operation]}</span>
        {diff && (
          <span className="flex gap-2 font-mono text-xs">
            <span className="text-success">+{diff.added}</span>
            <span className="text-danger">−{diff.removed}</span>
          </span>
        )}
        {expanded && diff && (
          <Button size="sm" variant="outline" onClick={() => setFull(!full)}>
            {full ? 'Show diff' : 'Full file'}
          </Button>
        )}
      </div>
      {expanded && (
        <div className="border-t">
          {!diff && (
            <p className="p-2 text-xs text-muted-foreground">
              {file.before === undefined && file.operation !== 'add'
                ? 'Previous version unavailable'
                : 'Large file · Full source'}
            </p>
          )}
          {diff && !full ? (
            <Hunk path={file.path} lines={diff.lines} />
          ) : (
            text !== undefined && <pre className="max-h-[65vh] overflow-auto p-4 text-xs leading-5">{text}</pre>
          )}
        </div>
      )}
    </section>
  )
}

export function PublicationDetails({ review }: { review: PublicationReview }) {
  const files = [...review.files].sort(
    (a, b) => Number(/scenarios\/\d+\.cjs$/.test(b.path)) - Number(/scenarios\/\d+\.cjs$/.test(a.path)),
  )
  const [expanded, setExpanded] = useState(() => new Set(files.slice(0, 1).map(f => f.path)))
  const all = expanded.size === files.length
  function open(path: string) {
    setExpanded(prev => new Set(prev).add(path))
    const index = files.findIndex(f => f.path === path)
    requestAnimationFrame(() => document.getElementById('review-file-' + index)?.scrollIntoView({ block: 'start' }))
  }
  const tests = review.items.filter(item => item.kind === 'test-case').length
  const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
  return (
    <div className="min-w-0 space-y-5">
      {review.items.length > 0 && (
        <section className="app-surface min-w-0 overflow-hidden rounded-xl">
          <div className={grid + ' border-b bg-muted/30 py-2 text-xs font-medium text-muted-foreground'}>
            <h2 className="col-span-2 px-4 text-foreground sm:col-span-1">
              {[
                tests && count(tests, 'test'),
                review.items.length - tests && count(review.items.length - tests, 'artifact'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </h2>
            <span className="px-4">Before</span>
            <span className="px-4">After</span>
          </div>
          <div className="divide-y">
            {review.items.map(item => (
              <Comparison key={item.id} item={item} open={open} />
            ))}
          </div>
        </section>
      )}
      {review.omitted.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="app-focus cursor-pointer">Excluded from Playwright ({review.omitted.length})</summary>
          <ul className="mt-2 space-y-2">
            {review.omitted.map((item, i) => (
              <li key={i}>
                {item.title} — {item.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      <section className="min-w-0 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="font-medium">{count(files.length, 'file')} changed</h2>
          {files.length > 1 && (
            <Button variant="ghost" size="sm" onClick={() => setExpanded(new Set(all ? [] : files.map(f => f.path)))}>
              <ChevronsUpDown />
              {all ? 'Collapse all' : 'Expand all'}
            </Button>
          )}
        </div>
        {files.map((file, i) => (
          <FileDiff
            key={file.path}
            file={file}
            id={'review-file-' + i}
            expanded={expanded.has(file.path)}
            toggle={() =>
              setExpanded(prev => {
                const next = new Set(prev)
                if (next.has(file.path)) next.delete(file.path)
                else next.add(file.path)
                return next
              })
            }
          />
        ))}
      </section>
    </div>
  )
}
