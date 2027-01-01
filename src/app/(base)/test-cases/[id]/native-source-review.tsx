'use client'
import { useRef, useState, useTransition } from 'react'
import {
  prepareNativeSourceAction,
  runNativeSourceQualificationAction,
} from '@/actions/engine-native/native-source-actions'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

type NativeRun = Extract<Awaited<ReturnType<typeof runNativeSourceQualificationAction>>, { ok: true }>
type Prepared = Extract<Awaited<ReturnType<typeof prepareNativeSourceAction>>, { ok: true }>
export function NativeSourceReview({
  projectId,
  caseId,
  expectedUpdatedAt,
  runEnabled,
  independentTargets,
  previousRun,
}: {
  projectId: string
  caseId: string
  expectedUpdatedAt: string
  runEnabled: boolean
  independentTargets?: boolean
  previousRun?: {
    id: string
    status: string
    result: NativeRun['result'] | null
    message: string | null
    testRunRunId?: string | null
  } | null
}) {
  const [run, setRun] = useState<NativeRun | null>(null)
  const [running, startRun] = useTransition()
  const submitting = useRef(false)
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [file, setFile] = useState('')
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  function prepare() {
    setError('')
    setRun(null)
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
  function qualify() {
    if (!prepared || submitting.current) return
    submitting.current = true
    const requestId = crypto.randomUUID()
    setError('')
    setRun(null)
    startRun(async () => {
      const result = await runNativeSourceQualificationAction({
        projectId,
        caseId,
        expectedUpdatedAt,
        artifactHash: prepared.artifactHash,
        requestId,
      }).finally(() => {
        submitting.current = false
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setRun(result)
    })
  }
  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm">Native source preview</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        <p className="text-xs text-muted-foreground">
          Prepare and inspect the selected engine&apos;s executable source. Download copies this exact retained
          revision.{' '}
          {independentTargets
            ? 'Choose a registered environment in Create run to execute the reviewed source.'
            : 'The native Run preview records a native TestRun for the explicitly configured owned fixture only; it is not a production or Journey verdict.'}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={prepare} disabled={pending || running}>
          {pending ? 'Preparing…' : 'Prepare native source'}
        </Button>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!run && previousRun && (
          <div className="rounded border p-3 text-sm" role="status">
            <p className="font-medium">
              Last native qualification ·{' '}
              {previousRun.result?.cases.map(c => c.status).join(', ') ?? previousRun.status.toLowerCase()}
            </p>
            {previousRun.message && <p className="text-xs text-muted-foreground">{previousRun.message}</p>}
            <p className="text-xs text-muted-foreground">Receipt {previousRun.id}</p>
            {previousRun.testRunRunId && (
              <Link
                className="text-sm underline"
                href={'/test-runs/' + previousRun.testRunRunId + '?project=' + projectId}
              >
                View fixture TestRun
              </Link>
            )}
          </div>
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
            {prepared.files.some(
              f =>
                f.path === 'credential-reporter.cjs' ||
                (f.path === 'actions.cjs' && f.source.includes('// appraise-native-credential-custody: v1')),
            ) && (
              <p className="rounded border bg-muted p-3 text-sm" role="note">
                {prepared.files.some(
                  f =>
                    f.path.startsWith('tests/') &&
                    (f.source.includes('"id":"browser.mouse.click"') ||
                      f.source.includes('credentialSubmissionPath:"/login"')),
                )
                  ? 'Managed credential login preview: one reviewed POST /login on the owned fixture requires your explicit permission. No redirect or second write is allowed.'
                  : 'Managed credential preview: fill the configured credential only on the owned fixture. The credential is resolved privately at runtime. Network writes are refused.'}
              </p>
            )}
            {independentTargets && (
              <Button
                nativeButton={false}
                variant="outline"
                size="sm"
                render={
                  <Link href={'/test-runs/create?project=' + encodeURIComponent(projectId)}>Start a reviewed run</Link>
                }
              />
            )}
            {runEnabled && !independentTargets && (
              <Button type="button" variant="outline" size="sm" onClick={qualify} disabled={running || pending}>
                {running ? 'Running native qualification…' : 'Run native on configured fixture'}
              </Button>
            )}
            {run && (
              <div className="space-y-1 rounded-lg border p-3 text-sm" role="status">
                <p className="font-medium">Native qualification result</p>
                {run.result.cases.map(c => (
                  <div key={c.caseId}>
                    <p>{c.status}</p>
                    <ul>
                      {c.steps.map(s => (
                        <li key={s.stepId}>
                          {s.status} · {s.stepId}
                          {s.error ? ' · ' + s.error : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">Receipt {run.id}</p>
                {run.testRunRunId && (
                  <Link className="text-sm underline" href={'/test-runs/' + run.testRunRunId + '?project=' + projectId}>
                    View fixture TestRun
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
