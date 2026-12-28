'use client'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { reviewProjectExport } from './project-export-action'
import { Counts, ExportDiff } from './export-diff'

type Response = Awaited<ReturnType<typeof reviewProjectExport>>
type Selection = {
  targetProjectId: string
  journeyId: string
  capsuleId: string
  capsuleHash: string
  environmentId: string
  environmentHash: string
  target: string
}

function Confirm({
  preview,
  busy,
  commit,
}: {
  preview: Extract<Response, { kind: 'preview' }>
  busy: boolean
  commit: () => void
}) {
  const [approved, setApproved] = useState(false)
  const replace = preview.confirmation.action === 'Replaced'
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap justify-between gap-2">
        <p>
          Portfolio revision {preview.revision} · <code>{preview.path}</code>
        </p>
        <Counts diff={preview.diff} />
      </div>
      <ExportDiff diff={preview.diff} />
      {replace && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} />
          Replace this entire file, including local edits. This cannot be undone here.
        </label>
      )}
      <Button type="button" size="sm" onClick={commit} disabled={busy || (replace && !approved)}>
        {replace
          ? 'Confirm replacement'
          : preview.confirmation.action === 'Added'
            ? 'Create file'
            : 'Record no changes'}
      </Button>
    </div>
  )
}
export function ProjectExportControl({ selection }: { selection: Selection }) {
  const [slot, setSlot] = useState(1)
  const [state, setState] = useState<Response>()
  const [busy, setBusy] = useState(false)
  async function submit(commit: boolean) {
    setBusy(true)
    try {
      const confirmation = commit && state?.kind === 'preview' ? state.confirmation : undefined
      setState(await reviewProjectExport({ selection: { ...selection, slot }, confirmation }))
    } catch {
      setState({ kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="space-y-3 rounded-lg border bg-card p-3 text-sm [overflow-wrap:anywhere]">
      <summary className="app-focus cursor-pointer font-medium">Export to project</summary>
      <p className="text-xs text-muted-foreground">
        Write one approved file in the selected local project. This does not run the test or commit to Git.
      </p>
      <label className="grid gap-1.5">
        Project destination
        <NativeSelect
          disabled={busy}
          value={slot}
          onChange={event => {
            setSlot(Number(event.target.value))
            setState(undefined)
          }}
        >
          {Array.from({ length: 20 }, (_, i) => i + 1).map(n => (
            <option key={n} value={n}>
              appraise-tests/case-{n}.{selection.target}.cjs
            </option>
          ))}
        </NativeSelect>
      </label>
      <Button type="button" variant="outline" size="sm" onClick={() => submit(false)} disabled={busy}>
        {busy ? 'Checking…' : 'Preview project changes'}
      </Button>
      {state?.kind === 'preview' && (
        <Confirm key={state.confirmation.id} preview={state} busy={busy} commit={() => submit(true)} />
      )}
      {state?.kind === 'receipt' && (
        <p role="status">
          {state.result} · {state.path} · Receipt {state.id}
          {state.result === 'Unverified' && ' · Check the destination before trying again.'}
        </p>
      )}
      {state?.kind === 'error' && (
        <p role="alert">
          Export unavailable or changed. Check the local destination and current approval, then preview again.
        </p>
      )}
    </details>
  )
}
