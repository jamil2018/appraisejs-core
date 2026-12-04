'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition, type FormEvent } from 'react'
import { saveScenarioDraft } from '@/actions/authoring/authoring-actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { scenarioDraftHref, withAuthoringReturn } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'
import type { AuthoringModule } from '@/services/authoring/authoring-browser'

const newSuiteOption = ':new-suite'
const selectClass = 'app-focus min-h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm'

export function NewScenarioForm({
  projectId,
  modules,
  moduleId,
  suiteId,
  returnTo,
}: {
  projectId: string
  modules: AuthoringModule[]
  moduleId?: string
  suiteId?: string
  returnTo: string
}) {
  const router = useRouter()
  const requestId = useRef<string | undefined>(undefined)
  const [choice, setChoice] = useState(suiteId ?? '')
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  const canChoose = !suiteId

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const suite =
      choice === newSuiteOption ? { kind: 'new', name: form.get('suiteName') } : { kind: 'existing', id: choice }
    const selectedModule = moduleId ?? (choice === newSuiteOption ? form.get('moduleId') : undefined)
    startTransition(async () => {
      setError('')
      const result = await saveScenarioDraft({
        kind: 'create',
        projectId,
        requestId: (requestId.current ??= crypto.randomUUID()),
        moduleId: selectedModule,
        suite,
        content: { title: form.get('title'), description: form.get('description') },
      }).catch(() => ({ error: 'Could not confirm the save. Retry it from this form.' }))
      if ('error' in result) return setError(result.error ?? 'Could not save this scenario draft.')
      router.push(scenarioDraftHref(projectId, result.id))
    })
  }

  return (
    <section aria-label="New scenario" className="app-subtle-surface rounded-xl border p-4">
      <h2 className="mb-3 font-semibold">New scenario</h2>
      <form onSubmit={submit} className="grid max-w-xl gap-3">
        {canChoose ? (
          <div className="grid gap-1.5">
            <Label htmlFor="scenario-suite">Suite</Label>
            <select
              id="scenario-suite"
              className={selectClass}
              value={choice}
              required
              onChange={event => setChoice(event.target.value)}
            >
              <option value="">Select a suite</option>
              {modules.map(
                module =>
                  module.suites.length > 0 && (
                    <optgroup key={module.id} label={module.label}>
                      {module.suites.map(suite => (
                        <option key={suite.id} value={suite.id}>
                          {suite.name}
                        </option>
                      ))}
                    </optgroup>
                  ),
              )}
              {modules.length > 0 && <option value={newSuiteOption}>Create a suite</option>}
            </select>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {modules.flatMap(module =>
              module.suites.filter(suite => suite.id === suiteId).map(suite => module.label + ' / ' + suite.name),
            )}
          </p>
        )}
        {choice === newSuiteOption && (
          <div className="grid gap-2">
            {!moduleId && (
              <>
                <Label htmlFor="scenario-new-suite-module">Module for the new suite</Label>
                <select id="scenario-new-suite-module" className={selectClass} name="moduleId" required>
                  <option value="">Select a module</option>
                  {modules.map(module => (
                    <option key={module.id} value={module.id}>
                      {module.label}
                    </option>
                  ))}
                </select>
              </>
            )}
            <Label htmlFor="scenario-new-suite-name">New suite name</Label>
            <Input id="scenario-new-suite-name" name="suiteName" minLength={3} maxLength={160} required />
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="scenario-title">Scenario name</Label>
          <Input id="scenario-title" name="title" required minLength={3} maxLength={160} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="scenario-description">What should this scenario check?</Label>
          <Textarea id="scenario-description" name="description" rows={2} maxLength={4000} />
        </div>
        <p className="text-sm text-muted-foreground">
          Draft / Not runnable. Suite attachment requires verified shared-resource coverage.
        </p>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending || modules.length === 0}>
            {pending ? 'Saving…' : 'Save draft'}
          </Button>
          <Button variant="outline" nativeButton={false} render={<Link href={returnTo} />}>
            Cancel
          </Button>
          {modules.length === 0 && (
            <Link
              className="app-focus text-sm underline"
              href={withAuthoringReturn(withProjectScope('/modules/create', projectId), returnTo)}
            >
              Create a module
            </Link>
          )}
        </div>
      </form>
    </section>
  )
}
