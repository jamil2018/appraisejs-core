'use client'

import { useState, useTransition, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { saveNativeSessionResourcesAction } from '@/actions/engine-native/native-session-source-actions'
import { exampleSessionConfiguration } from '@/lib/engine-native/native-session-authoring'

const subscribeHydration = () => () => {}
const hydrationReady = () => true
const hydrationPending = () => false

export function NativeSessionResourceEditor({
  projectId,
  caseId,
  expectedUpdatedAt,
  configuration,
  steps,
}: {
  projectId: string
  caseId: string
  expectedUpdatedAt: string
  configuration: string | null
  steps: Array<{ id: string; label: string }>
}) {
  const router = useRouter()
  const hydrated = useSyncExternalStore(subscribeHydration, hydrationReady, hydrationPending)
  const [text, setText] = useState(configuration ?? '')
  const [error, setError] = useState('')
  const [saving, start] = useTransition()
  const save = (value: string | null) => {
    if (!hydrated) return
    setError('')
    start(async () => {
      const result = await saveNativeSessionResourcesAction({
        projectId,
        caseId,
        expectedUpdatedAt,
        configuration: value,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      if (value === null) setText('')
      router.refresh()
    })
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Native browser sessions and identities</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Declare named, isolated browser resources. Schedule explicit open, authenticate, switch and close events
          against saved Action IDs. Identity references only; enter test-account values privately during Create Run.
          Suite reuse keeps only the approved host-only cookie in memory for this one run. No personal profiles,
          cross-origin login, or managed Journey login.
        </p>
        {steps.length > 0 && (
          <Button
            nativeButton
            type="button"
            variant="outline"
            onClick={() => setText(JSON.stringify(exampleSessionConfiguration(steps[0].id), null, 2))}
          >
            Use example session contract
          </Button>
        )}
        <details className="rounded border p-2 text-xs">
          <summary>Saved Action IDs</summary>
          <ul className="space-y-1 pt-2">
            {steps.map(s => (
              <li key={s.id}>
                {s.label} · <code>{s.id}</code>
              </li>
            ))}
          </ul>
        </details>
        <label htmlFor="native-session-resource-json" className="text-sm font-medium">
          Reviewed session resource and event configuration
        </label>
        <Textarea
          id="native-session-resource-json"
          value={text}
          disabled={!hydrated || saving}
          onChange={event => setText(event.target.value)}
          rows={14}
          className="font-mono text-xs"
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button nativeButton type="button" disabled={!hydrated || !text.trim() || saving} onClick={() => save(text)}>
            Save native session resources
          </Button>
          {configuration && (
            <Button
              nativeButton
              type="button"
              variant="outline"
              disabled={!hydrated || saving}
              onClick={() => save(null)}
            >
              Remove session resources
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
