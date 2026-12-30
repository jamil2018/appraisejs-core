'use client'

import { MessageSquare, Play } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import { useId, type ComponentProps, type Dispatch, type SetStateAction } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ActionTry } from '@/types/action-try'
import { ActionExampleFields } from './action-example-fields'
import type { ActionDraft } from './use-action-draft'

export type ActionTryEnvironment = { id: string; name: string; baseUrl: string }
export type ActionTryTarget = { environmentId: string; path: string }

export function ActionEnvironmentSelect({
  environments,
  onChange,
  value,
  ...trigger
}: Pick<ComponentProps<typeof SelectTrigger>, 'className' | 'disabled' | 'id' | 'variant'> & {
  environments: ActionTryEnvironment[]
  onChange: (environmentId: string) => void
  value: string
}) {
  return (
    <Select
      items={Object.fromEntries(environments.map(item => [item.id, item.name]))}
      value={value}
      onValueChange={environmentId => environmentId && onChange(environmentId)}
    >
      <SelectTrigger aria-label="Environment to try it on" {...trigger}>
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
  )
}

/** Which page to try the action on. */
function ActionTryTargetFields({
  environments,
  setTarget,
  target,
}: {
  environments: ActionTryEnvironment[]
  setTarget: Dispatch<SetStateAction<ActionTryTarget>>
  target: ActionTryTarget
}) {
  const id = useId()
  return (
    <>
      <div className="flex items-center gap-2">
        <Label htmlFor={`${id}-environment`} className="font-normal text-muted-foreground">
          on
        </Label>
        <ActionEnvironmentSelect
          id={`${id}-environment`}
          className="w-40"
          environments={environments}
          value={target.environmentId}
          onChange={environmentId => setTarget(current => ({ ...current, environmentId }))}
        />
      </div>
      <Input
        aria-label="Page to open first"
        className="w-44"
        placeholder="/products"
        value={target.path}
        onChange={event => setTarget(current => ({ ...current, path: event.target.value }))}
      />
    </>
  )
}

/** Runs the action with example values and shows what it did. Always in view, below the code. */
export function ActionTryPanel({
  draft,
  environments,
  onFix,
}: {
  draft: ActionDraft
  environments: ActionTryEnvironment[]
  /** Hands the failed try to the agent. */
  onFix?: () => void
}) {
  const { checks, ownCode, usesPage } = draft
  const ready = ownCode ? 'Try it' : 'Check it'
  return (
    <section
      aria-labelledby="action-try-heading"
      className="space-y-4 rounded-xl border border-border bg-secondary/40 p-4"
    >
      <fieldset disabled={Boolean(draft.work)} className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="action-try-heading" className="text-[15px] font-semibold">
            {ready}
          </h2>
          {usesPage && environments.length > 0 && (
            <ActionTryTargetFields environments={environments} setTarget={draft.setTarget} target={draft.target} />
          )}
          <Button
            type="button"
            size="sm"
            className="ml-auto"
            disabled={!draft.canTry}
            onClick={() => void draft.attempt()}
          >
            <Play aria-hidden="true" /> {draft.work === 'trying' ? 'Trying it…' : ready}
          </Button>
        </div>
        {usesPage && !environments.length && (
          <p className="text-sm text-muted-foreground">
            This action uses the page, so it needs an environment to try it on.{' '}
            <Link className="font-medium text-foreground underline" href="/settings/environments">
              Add an environment
            </Link>
          </p>
        )}
        {ownCode && <ActionExampleFields draft={draft} />}
        {usesPage && (
          <p className="text-xs leading-5 text-muted-foreground">
            It runs on the real page, signed out, so anything it changes there stays changed. It can’t use your files,
            AppraiseJS itself or saved passwords.
          </p>
        )}
      </fieldset>
      {onFix && ownCode && !checks.passed && (checks.diagnostics.length > 0 || checks.tries.length > 0) && (
        <Button type="button" size="sm" variant="outline" disabled={Boolean(draft.work)} onClick={onFix}>
          <MessageSquare aria-hidden="true" /> Ask the agent to fix it
        </Button>
      )}
      {checks.tries.length > 0 && (
        <div className="grid gap-3 xl:grid-cols-2">
          <ActionTryResults tries={checks.tries} />
        </div>
      )}
    </section>
  )
}

function ActionTryResults({ tries }: { tries: ActionTry[] }) {
  return tries.map(item => (
    <section
      key={item.name}
      aria-label={`Result of ${item.name}`}
      className="min-w-0 space-y-4 rounded-lg border border-border bg-card p-4"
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
        <Image
          unoptimized
          alt={`The page after ${item.name}`}
          className="h-auto w-full max-w-xl rounded-lg border border-border"
          height={720}
          src={item.screenshot}
          width={1280}
        />
      )}
    </section>
  ))
}
