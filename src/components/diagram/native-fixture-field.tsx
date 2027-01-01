'use client'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/** The browser picker makes selection explicit; the registered digest replaces any local path. */
export function NativeFixtureField({
  projectId,
  id,
  value,
  onChange,
  error,
}: {
  projectId: string
  id: string
  value: unknown
  onChange: (value: string) => void
  error?: string
}) {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const reference = typeof value === 'string' && value.startsWith('fixture:') ? value : ''
  async function bind() {
    if (!file || busy) return
    if (file.size > 1024 * 1024) {
      setFailure('Choose a test fixture no larger than 1 MiB.')
      return
    }
    setBusy(true)
    setFailure('')
    try {
      const params = new URLSearchParams({ project: projectId, name: file.name })
      const res = await fetch('/api/authoring/native-fixture?' + params, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      const result = await res.json()
      if (!res.ok || typeof result.reference !== 'string')
        throw Error(typeof result.error === 'string' ? result.error : 'Could not bind the fixture file.')
      onChange(result.reference)
      setFile(null)
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Could not bind the fixture file.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <Input
        id={id}
        type="file"
        disabled={busy}
        aria-invalid={Boolean(error)}
        onChange={e => {
          setFile(e.target.files?.[0] ?? null)
          setFailure('')
        }}
      />
      <p className="text-xs text-muted-foreground">
        Choose a synthetic, non-sensitive test file. Its exact bytes will be retained in the reviewed source and
        included in exports and CI. Local paths are never read by a test.
      </p>
      <Button type="button" variant="outline" size="sm" disabled={!file || busy} onClick={bind}>
        {busy ? 'Binding…' : 'Bind selected fixture'}
      </Button>
      {reference && (
        <p className="break-all text-xs text-muted-foreground" role="status">
          Bound fixture: {reference}
        </p>
      )}
      {!reference && typeof value === 'string' && value && (
        <p role="alert" className="text-sm text-destructive">
          Replace the old local path with a selected test fixture before native review.
        </p>
      )}
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </div>
  )
}
