'use client'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { reviewNativeProjectExport } from './native-project-export-action'

type Selection = {
  targetProjectId: string
  journeyId: string
  capsuleId: string
  capsuleHash: string
  environmentId: string
  environmentHash: string
  target: string
  artifactHash: string
}
type Response = Awaited<ReturnType<typeof reviewNativeProjectExport>>
export function NativeProjectExportControl({ selection }: { selection: Selection }) {
  const [state, setState] = useState<Response>()
  const [busy, setBusy] = useState(false)
  async function submit(commit: boolean) {
    setBusy(true)
    try {
      const confirmation = commit && state?.kind === 'preview' ? state.confirmation : undefined
      setState(await reviewNativeProjectExport({ selection, confirmation }))
    } catch {
      setState({ kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="space-y-3 rounded-lg border bg-card p-3 text-sm [overflow-wrap:anywhere]">
      <summary className="app-focus cursor-pointer font-medium">Export native source to project</summary>
      <p className="text-xs text-muted-foreground">
        Copies the exact native test package into your local project. Existing files will never be replaced. This does
        not run tests or commit to Git.
      </p>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => submit(false)}>
        {busy ? 'Checking…' : 'Preview native project files'}
      </Button>
      {state?.kind === 'preview' && (
        <div className="space-y-2">
          <p>
            <code>{state.path}/</code>
          </p>
          <p className="text-xs text-muted-foreground">
            {state.files.length} files · {state.action} · Source {state.executableHash}
          </p>
          <ul className="max-h-64 list-disc overflow-auto pl-5 text-xs">
            {state.files.map(f => (
              <li key={f.path}>
                <code>{f.path}</code> · {f.size.toLocaleString()} bytes
              </li>
            ))}
          </ul>
          <Button type="button" size="sm" disabled={busy} onClick={() => submit(true)}>
            {state.action === 'Added' ? 'Create exact source package' : 'Record unchanged package'}
          </Button>
        </div>
      )}
      {state?.kind === 'receipt' && (
        <p role="status">
          {state.result} · {state.path} · Receipt {state.id}
          {state.result === 'Unverified' && ' · Check the directory before trying again. No files were overwritten.'}
        </p>
      )}
      {state?.kind === 'error' && (
        <p role="alert">
          Export unavailable or changed. Check the retained approval and destination. Existing or partial local files
          are never overwritten.
        </p>
      )}
    </details>
  )
}
