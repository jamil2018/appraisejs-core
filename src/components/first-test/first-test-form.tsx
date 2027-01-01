'use client'

import { ArrowRight, LoaderCircle } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useId, useState, useTransition, type FormEvent } from 'react'

import { useRegistrationEngine } from '@/components/projects/register-project-dialog'
import { createFirstTestAction } from '@/actions/first-test/first-test-actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { withProjectScope } from '@/lib/project-scope'

type FirstTestFormProps = {
  /** Keep the test in this project instead of finding or registering one for the address. */
  projectId?: string
  defaultAddress?: string
  nativeReview?: boolean
}

export default function FirstTestForm({ projectId, defaultAddress = '', nativeReview = false }: FirstTestFormProps) {
  const { push } = useRouter()
  const id = useId()
  const [address, setAddress] = useState(defaultAddress)
  const { value } = useRegistrationEngine()
  const [override, setAutomationFramework] = useState<'PLAYWRIGHT' | 'SELENIUM'>()
  const automationFramework = override ?? value
  const [error, setError] = useState('')
  const [isPending, startTransition] = useTransition()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isPending) return
    setError('')
    startTransition(async () => {
      const result = await createFirstTestAction({
        address,
        targetProjectId: projectId,
        ...(nativeReview && !projectId ? { automationFramework } : {}),
      }).catch(() => ({
        success: false as const,
        error: 'Lost contact with AppraiseJS. Check that it is still running, then try again.',
      }))
      if (result.success)
        push(
          withProjectScope(
            result.testCaseId ? `/test-cases/${result.testCaseId}` : `/test-runs/${result.testRunId}?firstTest=1`,
            result.projectId,
          ),
        )
      else setError(result.error)
    })
  }

  return (
    <form onSubmit={submit} className="flex w-full min-w-0 max-w-xl flex-col gap-2 text-left">
      {nativeReview && !projectId && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-engine`}>Automation engine</Label>
          <select
            id={`${id}-engine`}
            value={automationFramework}
            onChange={event => setAutomationFramework(event.target.value === 'SELENIUM' ? 'SELENIUM' : 'PLAYWRIGHT')}
            disabled={isPending}
            className="rounded-md border border-border bg-background px-3 py-2 text-sm"
          >
            <option value="PLAYWRIGHT">Playwright</option>
            <option value="SELENIUM">Selenium</option>
          </select>
        </div>
      )}
      <Label htmlFor={`${id}-address`}>Web address</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id={`${id}-address`}
          value={address}
          onChange={event => {
            setAddress(event.target.value)
            setError('')
          }}
          inputMode="url"
          autoComplete="url"
          placeholder="https://example.com"
          readOnly={isPending}
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        />
        <Button type="submit" className="shrink-0" disabled={isPending || !address.trim()}>
          {isPending ? 'Creating test…' : nativeReview ? 'Create and review test' : 'Create and run test'}
          {isPending ? (
            <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
          ) : (
            <ArrowRight aria-hidden="true" />
          )}
        </Button>
      </div>
      <p id={`${id}-help`} role="status" className="text-xs text-muted-foreground">
        {isPending
          ? 'Opening the page twice as a signed-out visitor to find something that stays the same.'
          : 'Use a page you own or are authorized to test. It opens signed out, without anything after “?”.'}
      </p>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
    </form>
  )
}
