'use client'
import { useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { saveNativeFlowAction } from '@/actions/engine-native/native-flow-actions'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

// Prevent input into an SSR-rendered controlled textarea before React can
// receive the input event; hydration must never append to or replace a draft.
const subscribeHydration = () => () => {}
const hydrationReady = () => true
const hydrationPending = () => false

export function NativeFlowEditor({
  projectId,
  caseId,
  expectedUpdatedAt,
  flowJson,
  steps,
  sessionResources = false,
}: {
  projectId: string
  caseId: string
  expectedUpdatedAt: string
  flowJson: string | null
  steps: Array<{ id: string; label: string }>
  sessionResources?: boolean
}) {
  const router = useRouter()
  const hydrated = useSyncExternalStore(subscribeHydration, hydrationReady, hydrationPending)
  const [text, setText] = useState(() =>
    JSON.stringify(
      flowJson
        ? JSON.parse(flowJson)
        : {
            version: 1,
            setup: [],
            body: steps.map((step, index) => ({ kind: 'action', id: 'step_' + (index + 1), stepId: step.id })),
            teardown: [],
          },
      null,
      2,
    ),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(flowText: string | null) {
    if (busy || !hydrated) return
    setBusy(true)
    setError('')
    try {
      const result = await saveNativeFlowAction({ projectId, caseId, expectedUpdatedAt, flowText })
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    } catch {
      setError('The native flow could not be saved.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-sm">Executable native flow</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        <p className="text-xs text-muted-foreground">
          Author a bounded flow using saved Action IDs. This does not run anything. Prepare and review the exact new
          source before execution. Use synthetic inputs only; they become part of exported source.
          {sessionResources && (
            <>
              {' '}
              Named session events are literal Actions: open and authenticate in setup, switch outside branches and
              loops, close each resource in teardown. Remove this flow before changing session events.
            </>
          )}
        </p>
        <details className="space-y-2 text-xs">
          <summary className="font-medium">Action IDs and native flow syntax</summary>
          <ul>
            {steps.map(s => (
              <li key={s.id} className="break-all">
                <code>{s.id}</code> · {s.label}
              </li>
            ))}
          </ul>
          <p>
            Root: version 1, setup, body and teardown arrays. Nodes: action, group, if (condition, then, else), repeat
            (count 1–16), foreach (binding, values, children), foreachStored (binding, source, maxItems, children),
            parameters (rows with id and values, children). Use literal and typed reference expressions, comparisons,
            transformations and JSON pointers.
          </p>
          <p>
            Maximum 128 Action occurrences. Teardown runs on ordinary failed setup/body execution, but cannot be
            promised after process interruption or forced termination. Flow is supported for standard independent native
            execution only; not managed Journey, collaborative scenario exchange or custom/credential Actions. Remove
            flow before changing saved Action templates.
          </p>
        </details>
        <Textarea
          aria-label="Native flow JSON"
          className="min-h-48 font-mono text-xs"
          value={text}
          disabled={busy || !hydrated}
          onChange={e => setText(e.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy || !hydrated} onClick={() => save(text)}>
            Save executable flow
          </Button>
          {flowJson && (
            <Button type="button" variant="outline" size="sm" disabled={busy || !hydrated} onClick={() => save(null)}>
              Restore linear execution
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
