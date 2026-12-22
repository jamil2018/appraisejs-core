import { ProjectExports } from './project-export-history'
import Link from 'next/link'
import { ChevronRight, FileCode2, Files } from 'lucide-react'
import { withProjectScope } from '@/lib/project-scope'
import type { Data } from './journey-test-scope'

type Entry = Data['summary']['history'][number]
type Row = Entry['records'][number]
type FileEntry = NonNullable<Row['files']>[number]
type Lines = { number: number; text: string }[]

// The v2 generator emits one pair per selected node. Never infer a
// modification by comparing different capsules, even on a linked retry.
export function generatedLines(files: FileEntry[], file: FileEntry, lines?: Lines) {
  if (!lines?.length || (file.role !== 'feature' && file.role !== 'binding')) return
  const feature = files.filter(f => f.role === 'feature')
  const binding = files.filter(f => f.role === 'binding')
  if (feature.length !== 1 || binding.length !== 1) return
  const id = /^features\/(authored_[a-f0-9]{64})\.feature$/.exec(feature[0].path)?.[1]
  if (!id || binding[0].path !== 'bindings/' + id + '.mjs') return
  return lines
}

function Additions({ lines, feature }: { lines: Lines; feature: boolean }) {
  return (
    <div className="border-t bg-background">
      <p className="px-4 py-2 text-xs text-muted-foreground">
        {feature ? 'Verified Gherkin steps' : 'Verified registration headers · Inputs and bodies omitted'} · Generated
        lines only
      </p>
      <pre
        tabIndex={0}
        aria-label={(feature ? 'Feature' : 'Binding') + ' code excerpt'}
        className="app-focus max-h-72 overflow-auto whitespace-pre-wrap bg-success-surface text-xs leading-5"
      >
        {lines.map(line => (
          <code key={line.number} className="flex">
            <span aria-hidden="true" className="w-14 shrink-0 select-none pr-3 text-right text-success">
              {line.number} +
            </span>
            <span className="min-w-0 pr-2">{line.text}</span>
          </code>
        ))}
      </pre>
    </div>
  )
}

function FileRow({ file, row, entry, projectId }: { file: FileEntry; row: Row; entry: Entry; projectId: string }) {
  const lines = generatedLines(row.files ?? [], file, entry.cycle.excerpts.get(row.testRunId + '/' + file.path))
  const native = file.role === 'native-script'
  const title = file.role === 'feature' ? 'Gherkin feature' : native ? 'Native script' : 'Step bindings'
  return (
    <details className="group/file min-w-0">
      <summary className="app-focus cursor-pointer list-none hover:bg-muted/60">
        <span className="flex items-center gap-2 px-4 py-3 text-xs sm:px-5">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground group-open/file:rotate-90"
          />
          <FileCode2 className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          <span className="min-w-0 flex-1">
            <span className="font-medium text-info">{title}</span>
            <span className="mt-1 block truncate font-mono text-muted-foreground">
              {file.path.replace(/(authored_[a-f0-9]{8})[a-f0-9]{56}\./, '$1….')}
            </span>
          </span>
          <span className="hidden tabular-nums text-muted-foreground sm:block">
            {file.size.toLocaleString('en-US')} B
          </span>
          <span className="w-14 shrink-0 text-right text-muted-foreground sm:w-20">Cycle {entry.number}</span>
          <span className="w-20 shrink-0 text-right font-medium text-muted-foreground">
            {lines ? 'Generated' : native ? 'Source' : 'Unavailable'}
          </span>
        </span>
      </summary>
      <div className="border-t bg-muted/40 px-4 py-2 text-xs">
        <code>{file.path}</code> · {file.size} bytes · Run {row.testRunId}
      </div>
      {lines ? (
        <Additions lines={lines} feature={file.role === 'feature'} />
      ) : native ? (
        <Link
          className="app-focus block p-4 text-info underline"
          href={withProjectScope('/test-runs/' + encodeURIComponent(row.testRunId), projectId) + '#native-source'}
        >
          Review native source
        </Link>
      ) : (
        <p className="p-4">Verified generated lines unavailable.</p>
      )}
    </details>
  )
}

export function RuntimeFiles({ data, projectId }: { data: Data; projectId: string }) {
  const entries = data.summary.history.flatMap(entry => entry.records.map(row => ({ entry, row })))
  const total = entries.reduce((n, { row }) => n + (row.files?.length ?? 0), 0)
  return (
    <section aria-label="Changed files" className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Files className="size-4 text-info" />
          Changed files
        </h2>
        <span className="text-xs text-muted-foreground">
          {total ? total + ' runtime files across runs' : 'Runtime files unavailable'}
          {total > 0 && data.summary.missingManifests > 0 ? ' · Partial' : ''}
        </span>
      </header>
      <ProjectExports data={data} />
      <h3 className="px-5 py-3 text-sm font-medium">Runtime files</h3>
      {entries.map(({ entry, row }) =>
        row.files?.length ? (
          row.files.map(file => <FileRow key={row.testRunId + '/' + file.path} {...{ entry, row, file, projectId }} />)
        ) : (
          <p className="p-4" key={row.testRunId}>
            Cycle {entry.number} · Runtime file evidence unavailable.
          </p>
        ),
      )}
      <p className="px-5 py-3 text-xs text-muted-foreground">
        Each run has its own generated files. Expand a file to review verified excerpts. No Git baseline was recorded.
      </p>
    </section>
  )
}
