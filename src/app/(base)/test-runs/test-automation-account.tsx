'use client'
import { useEffect, useState, useRef, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { AutomationAccountFields } from '@/components/automation-account-fields'
import { testAutomationAccount } from './test-account-actions'
export function TestAutomationAccount({
  projectId,
  caseId,
  environmentId,
  scopeVersion,
  identity,
  onReady,
}: {
  identity: string
  onReady: (id: string) => void
  projectId: string
  caseId: string
  environmentId: string
  scopeVersion: number
}) {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof testAutomationAccount>>>()
  const [busy, start] = useTransition()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let active = true
    testAutomationAccount({ projectId, caseId, environmentId, scopeVersion })
      .then(result => {
        if (active) setStatus(result)
      })
      .catch(() => {
        if (active) setStatus('unavailable')
      })
    return () => {
      active = false
    }
  }, [caseId, projectId, environmentId, scopeVersion])
  useEffect(() => {
    onReady(status === 'saved' || status === 'existing' ? identity : '')
    return () => onReady('')
  }, [identity, onReady, status])
  if (!status || status === 'existing') return null
  if (status === 'saved')
    return (
      <p className="text-xs text-muted-foreground">
        The selected test uses the saved automation account for this environment.
      </p>
    )
  if (status === 'unavailable')
    return (
      <p role="alert" className="text-sm">
        Check the system credential store and refresh before starting this test.
      </p>
    )
  if (status === 'missing_reference')
    return (
      <p role="alert" className="text-sm">
        This environment’s automation password reference is unavailable to Appraise. Configure its process environment
        variable, then refresh this page before starting the test.
      </p>
    )
  function save() {
    const username = ref.current!.querySelector<HTMLInputElement>('input[name=username]')!
    const password = ref.current!.querySelector<HTMLInputElement>('input[name=password]')!
    if (!username.value.trim() || !password.value) {
      ;(!username.value.trim() ? username : password).focus()
      return
    }
    const account = { username: username.value, password: password.value }
    password.value = ''
    username.value = ''
    start(async () => {
      try {
        setStatus(await testAutomationAccount({ projectId, caseId, environmentId, scopeVersion, account }))
      } catch {
        setStatus('unavailable')
      }
    })
  }
  return (
    <div className="space-y-3 rounded-lg border p-3" ref={ref}>
      <AutomationAccountFields busy={busy} />
      <Button size="sm" type="button" onClick={save} disabled={busy}>
        Save test account
      </Button>
    </div>
  )
}
