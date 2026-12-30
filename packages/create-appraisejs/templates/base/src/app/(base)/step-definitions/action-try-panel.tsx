'use client'

import Link from 'next/link'
import { useId, type Dispatch, type SetStateAction } from 'react'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export type ActionTryEnvironment = { id: string; name: string; baseUrl: string }
export type ActionTryTarget = { environmentId: string; path: string }
export type ActionTry = {
  name: string
  passed: boolean
  durationMs: number
  error?: string
  line?: number
  logs: string[]
  url?: string
  screenshot?: string
}

/** Which page to try the action on. */
export function ActionTryTargetFields({
  environments,
  setTarget,
  target,
}: {
  environments: ActionTryEnvironment[]
  setTarget: Dispatch<SetStateAction<ActionTryTarget>>
  target: ActionTryTarget
}) {
  const id = useId()
  if (!environments.length)
    return (
      <p className="text-sm text-muted-foreground">
        This action uses the page, so it needs an environment to try it on.{' '}
        <Link className="font-medium text-foreground underline" href="/settings/environments">
          Add an environment
        </Link>
      </p>
    )
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${id}-environment`}>Try it on</Label>
          <Select
            items={Object.fromEntries(environments.map(item => [item.id, item.name]))}
            value={target.environmentId}
            onValueChange={environmentId => setTarget(current => ({ ...current, environmentId }))}
          >
            <SelectTrigger id={`${id}-environment`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {environments.map(item => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-path`}>Page to open first</Label>
          <Input
            id={`${id}-path`}
            placeholder="/products"
            value={target.path}
            onChange={event => setTarget(current => ({ ...current, path: event.target.value }))}
          />
        </div>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        The action runs on the real page, signed out, so anything it changes there stays changed. It can use the page.
        It can’t use your files, AppraiseJS itself or saved passwords.
      </p>
    </div>
  )
}

export function ActionTryResults({ tries }: { tries: ActionTry[] }) {
  return tries.map(item => (
    <section
      key={item.name}
      aria-label={`Result of ${item.name}`}
      className="space-y-4 rounded-lg border border-border bg-secondary p-4"
    >
      <div className="min-w-0 space-y-2 text-sm">
        <h3 className={item.passed ? 'font-medium text-success' : 'font-medium text-danger'}>
          {item.name} {item.passed ? 'passed' : 'failed'}
          {item.line ? ` on line ${item.line}` : ''}
        </h3>
        <p className="break-all text-xs text-muted-foreground">
          {(item.durationMs / 1000).toFixed(1)} s{item.url ? `, ended on ${item.url}` : ''}
        </p>
        {item.error && (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-danger-border bg-danger-surface p-3 text-xs text-danger">
            {item.error}
          </pre>
        )}
        {item.logs.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">Messages from the code</summary>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">
              {item.logs.join('\n')}
            </pre>
          </details>
        )}
      </div>
      {item.screenshot && (
        // eslint-disable-next-line @next/next/no-img-element -- a picture held in the response, not a file to optimise
        <img
          alt={`The page after ${item.name}`}
          className="w-full max-w-xl rounded-lg border border-border"
          src={item.screenshot}
        />
      )}
    </section>
  ))
}
