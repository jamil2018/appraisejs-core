import { ChevronRight, FileDiff } from 'lucide-react'
import type { Data } from './journey-test-scope'
import { Counts, ExportDiff } from './export-diff'

function Receipt({ entry }: { entry: NonNullable<Data['exports'][number]> }) {
  const { proof, path, receipt } = entry
  const { approval } = proof
  return (
    <details className="group/export min-w-0">
      <summary className="app-focus flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 text-xs hover:bg-muted/50 sm:px-5">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open/export:rotate-90" />
        <span className="min-w-[9rem] flex-1">
          <code className="text-info">{path}</code>
          <span className="mt-1 block text-muted-foreground">
            Portfolio revision {approval.revision} · {new Date(receipt?.time ?? proof.time).toUTCString()}
          </span>
        </span>
        {receipt?.diff && <Counts diff={receipt.diff} />}
        <span className="w-20 text-right font-medium">{receipt?.result ?? 'Unverified'}</span>
      </summary>
      <div className="space-y-3 bg-background/60 px-4 py-3 text-xs sm:px-5">
        {receipt?.diff ? (
          <ExportDiff diff={receipt.diff} />
        ) : (
          <p>Completion or file verification unavailable. The destination may have changed.</p>
        )}
        <Provenance entry={entry} />{' '}
      </div>
    </details>
  )
}
function NativeReceipt({ entry }: { entry: NonNullable<Data['nativeExports'][number]> }) {
  const { proof, receipt } = entry
  return (
    <details className="group/export min-w-0">
      <summary className="app-focus flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3 text-xs hover:bg-muted/50 sm:px-5">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open/export:rotate-90" />
        <span className="min-w-[9rem] flex-1">
          <code className="break-all text-info">{proof.path}/</code>
          <span className="mt-1 block text-muted-foreground">
            Native {proof.selection.target} · Portfolio revision {proof.approval.revision} ·{' '}
            {new Date(receipt?.time ?? proof.time).toUTCString()}
          </span>
        </span>
        <span className="w-20 text-right font-medium">{receipt?.result ?? 'Unverified'}</span>
      </summary>
      <div className="space-y-2 bg-background/60 px-4 py-3 text-xs sm:px-5">
        <p className="break-all">Source {proof.executableHash}</p>
        <p>
          {proof.files.length} exact native source files · Receipt {proof.id}
        </p>
        {!receipt && <p>Completion or directory verification unavailable. Check the local destination.</p>}
        <ul className="max-h-64 list-disc overflow-auto pl-5">
          {proof.files.map(f => (
            <li key={f.path}>
              <code>{f.path}</code> · {f.size.toLocaleString()} bytes
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}
export function ProjectExports({ data }: { data: Data }) {
  const valid = data.exports.filter(e => e !== null)
  const native = data.nativeExports ?? []
  const validNative = native.filter(e => e !== null)
  const count = data.exports.length + native.length
  return (
    <section aria-label="Project exports" className="divide-y">
      <h3 className="flex items-center gap-2 px-5 py-3 text-sm font-medium">
        <FileDiff className="size-4 text-info" />
        Project exports · {count || 'No receipts'}
      </h3>
      {!count && (
        <p className="px-5 py-3 text-xs text-muted-foreground">
          Repository changes unavailable. Older reports and browser downloads have no project export receipts.
        </p>
      )}
      {(valid.length !== data.exports.length || validNative.length !== native.length) && (
        <p className="px-5 py-3 text-warning">Some receipts could not be verified.</p>
      )}
      {valid.map(entry => (
        <Receipt key={entry.proof.id} entry={entry} />
      ))}
      {validNative.map(entry => (
        <NativeReceipt key={entry.proof.id} entry={entry} />
      ))}
    </section>
  )
}

function Provenance({ entry }: { entry: NonNullable<Data['exports'][number]> }) {
  const { proof, receipt } = entry
  const { approval } = proof
  return (
    <details className="space-y-1 text-muted-foreground">
      <summary className="app-focus cursor-pointer">Receipt {proof.id}</summary>
      <p>Scenario · {approval.scenarioRevisionId}</p>
      <p>Approval · {approval.decisionId}</p>
      <p>Cycle · {approval.cycleId}</p>
      <p>Prepared source · {proof.selection.capsuleId}</p>
      <p>Before · {proof.before ?? 'File absent'}</p>
      <p>After · {receipt?.after ?? 'Unverified'}</p>
    </details>
  )
}
