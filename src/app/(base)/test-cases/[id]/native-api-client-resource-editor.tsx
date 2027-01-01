'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { saveNativeApiClientResourcesAction } from '@/actions/engine-native/native-api-client-source-actions'

const example = [
  {
    name: 'checkoutApi',
    identity: { ref: 'CHECKOUT_TEST', kind: 'bearer' },
    requests: [{ method: 'GET', path: '/api/checkout', queryJson: '{}' }],
  },
]
export function NativeApiClientResourceEditor({
  projectId,
  caseId,
  expectedUpdatedAt,
  configuration,
}: {
  projectId: string
  caseId: string
  expectedUpdatedAt: string
  configuration: string | null
}) {
  const router = useRouter()
  const [text, setText] = useState(configuration ?? '')
  const [error, setError] = useState('')
  const [saving, start] = useTransition()
  function save(value: string | null) {
    setError('')
    start(async () => {
      const result = await saveNativeApiClientResourcesAction({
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
        <CardTitle className="text-base">Native API client identities</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Declare named Bearer or Basic fixture clients and exact method, path and query scopes for saved API Actions.
          Select the client name in each request&apos;s clientRef input. Only synthetic owned loopback fixtures and API-only
          scenarios are currently admitted. Never enter tokens, usernames or passwords here; supply them privately in
          Create Run.
        </p>
        <Button nativeButton type="button" variant="outline" onClick={() => setText(JSON.stringify(example, null, 2))}>
          Use example API client declaration
        </Button>
        <label htmlFor="native-api-client-json" className="text-sm font-medium">
          Reviewed API client declarations
        </label>
        <Textarea
          id="native-api-client-json"
          value={text}
          rows={12}
          className="font-mono text-xs"
          onChange={event => setText(event.target.value)}
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button nativeButton type="button" disabled={!text.trim() || saving} onClick={() => save(text)}>
            Save API clients
          </Button>
          {configuration && (
            <Button nativeButton type="button" variant="outline" disabled={saving} onClick={() => save(null)}>
              Remove API clients
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
