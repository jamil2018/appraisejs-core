'use client'
import { useState, useTransition } from 'react'
import { prepareNativeSourceAction } from '@/actions/engine-native/native-source-actions'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

type Prepared = Extract<Awaited<ReturnType<typeof prepareNativeSourceAction>>, { ok: true }>
export function NativeSourceReview({
  projectId,
  caseId,
  expectedUpdatedAt,
}: {
  projectId: string
  caseId: string
  expectedUpdatedAt: string
}) {
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [file, setFile] = useState('')
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  function prepare() {
    setError('')
    setPrepared(null)
    startTransition(async () => {
      const result = await prepareNativeSourceAction({ projectId, caseId, expectedUpdatedAt })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setPrepared(result)
      setFile(result.files.find(f => f.path.startsWith('tests/'))?.path ?? result.files[0]?.path ?? '')
    })
  }
  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm">Native source preview</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        <p className="text-xs text-muted-foreground">
          Prepare and inspect the selected engine&apos;s executable source. Download copies this exact retained revision.
          Managed native runs are still under qualification.
        </p>
        <Button type="button" variant="outline" size="sm" onClick={prepare} disabled={pending}>
          {pending ? 'Preparing…' : 'Prepare native source'}
        </Button>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {prepared && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {prepared.engine} · {prepared.executableHash.slice(0, 19)}
            </p>
            <label className="block text-sm">
              Source file{' '}
              <select
                className="ml-1 rounded border bg-background p-1"
                value={file}
                onChange={e => setFile(e.target.value)}
              >
                {prepared.files.map(f => (
                  <option key={f.path} value={f.path}>
                    {f.path}
                  </option>
                ))}
              </select>
            </label>
            <pre className="max-h-96 overflow-auto rounded border bg-muted p-3 text-xs">
              {prepared.files.find(f => f.path === file)?.source}
            </pre>
            <Button
              nativeButton={false}
              variant="outline"
              size="sm"
              render={
                <a
                  href={
                    '/api/authoring/native-export?' +
                    new URLSearchParams({ project: projectId, artifact: prepared.artifactHash })
                  }
                />
              }
            >
              Download exact source
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
