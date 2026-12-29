'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition, type FormEvent } from 'react'
import { saveScenarioDraft } from '@/actions/authoring/authoring-actions'
import { CreateModulePopover } from '@/components/modules/create-module-popover'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { scenarioDraftHref, withAuthoringReturn } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'
import type { AuthoringModule } from '@/services/authoring/authoring-browser'

const newSuiteOption = ':new-suite'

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
  const [newSuiteModule, setNewSuiteModule] = useState('')
  const [suiteError, setSuiteError] = useState(false)
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  const canChoose = !suiteId
  const suiteOptions = modules.flatMap(module => module.suites.map(suite => ({ value: suite.id, label: suite.name })))
  if (modules.length > 0) suiteOptions.push({ value: newSuiteOption, label: 'Create a suite' })
  const moduleOptions = modules.map(module => ({ value: module.id, label: module.label }))

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const suite =
      choice === newSuiteOption ? { kind: 'new', name: form.get('suiteName') } : { kind: 'existing', id: choice }
    const selectedModule = moduleId ?? (choice === newSuiteOption ? newSuiteModule : undefined)
    if (!choice || (choice === newSuiteOption && !selectedModule)) {
      setSuiteError(!choice)
      setError(choice ? 'Choose a module for the new suite.' : '')
      return
    }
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
      <h2 className="font-semibold">New scenario</h2>
      <p className="mb-3 text-sm text-muted-foreground">
        Save a draft, then add the steps and publish it to a suite before running it.
      </p>
      <form onSubmit={submit} className="grid max-w-xl gap-3">
        {canChoose ? (
          <div className="grid gap-1.5">
            <Label htmlFor="scenario-suite">Suite</Label>
            <Select
              items={suiteOptions}
              value={choice}
              onValueChange={value => {
                setChoice(value)
                setSuiteError(false)
              }}
              disabled={!modules.length}
            >
              <SelectTrigger
                id="scenario-suite"
                aria-invalid={suiteError || undefined}
                aria-describedby={suiteError || !modules.length ? 'scenario-suite-hint' : undefined}
              >
                <SelectValue placeholder="Select a suite" />
              </SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                {modules.map(
                  module =>
                    module.suites.length > 0 && (
                      <SelectGroup key={module.id}>
                        <SelectGroupLabel className="px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">
                          {module.label}
                        </SelectGroupLabel>
                        {module.suites.map(suite => (
                          <SelectItem key={suite.id} value={suite.id} className="break-words">
                            {suite.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ),
                )}
                {modules.length > 0 && <SelectItem value={newSuiteOption}>Create a suite</SelectItem>}
              </SelectContent>
            </Select>
            {(suiteError || !modules.length) && (
              <p
                id="scenario-suite-hint"
                role={suiteError ? 'alert' : undefined}
                className={suiteError ? 'text-sm text-danger' : 'text-sm text-muted-foreground'}
              >
                {modules.length ? 'Choose a suite.' : 'Create a module before adding a scenario.'}
              </p>
            )}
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
                <Select items={moduleOptions} value={newSuiteModule} onValueChange={setNewSuiteModule}>
                  <SelectTrigger id="scenario-new-suite-module">
                    <SelectValue placeholder="Select a module" />
                  </SelectTrigger>
                  <SelectContent className="max-w-[calc(100vw-2rem)]">
                    {moduleOptions.map(module => (
                      <SelectItem key={module.value} value={module.value} className="break-words">
                        {module.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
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
          <Button
            type="button"
            variant="ghost"
            nativeButton={false}
            render={
              <Link
                href={withAuthoringReturn(withProjectScope('/test-cases/create-from-template', projectId), returnTo)}
              />
            }
          >
            Use an existing scenario template
          </Button>
          {modules.length === 0 && (
            <CreateModulePopover
              projectId={projectId}
              trigger={
                <button type="button" className="app-focus text-sm underline">
                  Create a module
                </button>
              }
            />
          )}
        </div>
      </form>
    </section>
  )
}
