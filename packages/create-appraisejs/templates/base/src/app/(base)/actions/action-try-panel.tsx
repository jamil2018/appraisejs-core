'use client'

import { CircleCheck, CircleX, FlaskConical, MessageSquare, Play } from 'lucide-react'
import Image from 'next/image'
import { AddEnvironmentLink } from './add-environment-link'
import { useId, useState, type ComponentProps, type Dispatch, type SetStateAction } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ActionTry } from '@/types/action-try'
import { RuntimePicker } from './step-definition-execution-settings'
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
      <div className="min-w-0 space-y-2">
        <Label htmlFor={`${id}-environment`} className="font-normal text-muted-foreground">
          Environment
        </Label>
        <ActionEnvironmentSelect
          id={`${id}-environment`}
          className="w-full"
          environments={environments}
          value={target.environmentId}
          onChange={environmentId => setTarget(current => ({ ...current, environmentId }))}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={id} className="font-normal text-muted-foreground">
          Page to open first
        </Label>
        <Input
          id={id}
          aria-label="Page to open first"
          className="w-full"
          placeholder="/products"
          value={target.path}
          onChange={event => setTarget(current => ({ ...current, path: event.target.value }))}
        />
      </div>
    </>
  )
}

/** Runs the action with example values and shows what it did. Shares the current draft with the assistant. */
export function ActionTryPanel({
  draft,
  environments,
  onFix,
  review = false,
}: {
  review?: boolean
  draft: ActionDraft
  environments: ActionTryEnvironment[]
  /** Hands the failed try to the agent. */
  onFix?: () => void
}) {
  const { checks, ownCode, usesPage } = draft
  const failed = !checks.passed && Boolean(checks.diagnostics.length || checks.tries.length)
  const ready = ownCode ? 'Try it' : 'Check it'
  const [editing, setEditing] = useState(false)
  const hasResults = review && checks.tries.length > 0
  const compact = hasResults && !editing
  const place = environments.find(item => item.id === draft.target.environmentId)
  return (
    <section
      id="action-tests"
      tabIndex={-1}
      aria-labelledby="action-try-heading"
      className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4"
    >
      <fieldset disabled={Boolean(draft.work)} className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="action-try-heading" className="flex items-center gap-2.5 font-semibold">
            <span className="grid size-9 place-items-center rounded-xl bg-success/10 text-success ring-1 ring-inset ring-success/20">
              <FlaskConical className="size-[18px]" aria-hidden="true" />
            </span>
            Test run
          </h2>
          <span className="ml-auto" />
          {hasResults && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={editing}
              onClick={() => setEditing(!editing)}
            >
              {editing ? 'Show results' : 'Edit tests'}
            </Button>
          )}
          <Button type="button" size="sm" disabled={!draft.canTry} onClick={() => void draft.attempt()}>
            <Play aria-hidden="true" /> {draft.work === 'trying' ? 'Trying it…' : ready}
          </Button>
        </div>
        {compact && usesPage && (
          <p className="break-words text-sm text-muted-foreground">
            Browser site · {place?.name} {draft.target.path}
          </p>
        )}
        <TestInputs draft={draft} compact={compact} environments={environments} />
      </fieldset>
      {onFix && ownCode && failed && (
        <Button type="button" size="sm" variant="outline" disabled={Boolean(draft.work)} onClick={onFix}>
          <MessageSquare aria-hidden="true" /> Ask the agent to fix it
        </Button>
      )}
      {checks.tries.length > 0 && (
        <div className="grid min-w-0 gap-3 [container-type:inline-size]">
          <ActionTryResults tries={checks.tries} examples={compact ? draft.definition.agent.examples : undefined} />
        </div>
      )}
    </section>
  )
}

function ActionTryResults({
  tries,
  examples,
}: {
  tries: ActionTry[]
  examples?: ActionDraft['definition']['agent']['examples']
}) {
  return tries.map((item, index) => (
    <section
      key={item.name}
      aria-label={`Result of ${item.name}`}
      className="min-w-0 space-y-4 rounded-lg border border-border bg-card p-4"
    >
      <div className="min-w-0 space-y-2 text-sm">
        <div
          className={
            examples
              ? 'grid min-w-0 items-start gap-3 [@container(min-width:35rem)]:grid-cols-[minmax(8rem,1fr)_minmax(0,1fr)_minmax(0,1.4fr)]'
              : 'space-y-2'
          }
        >
          <TrialStatus item={item} compact={Boolean(examples)} />
          {examples && <TrialInputs inputs={examples[index]?.inputs ?? {}} />}
          {item.comparisons && (
            <div className="min-w-0 space-y-2">
              <OutputComparisons comparisons={item.comparisons} compact={Boolean(examples)} />
            </div>
          )}
        </div>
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

function OutputComparisons({
  comparisons,
  compact,
}: {
  comparisons: NonNullable<ActionTry['comparisons']>
  compact: boolean
}) {
  return comparisons.map(comparison => (
    <div
      key={comparison.name}
      className={compact ? 'space-y-1' : 'space-y-2 rounded-lg border border-border bg-background/50 p-3'}
    >
      <h4 className={compact && comparison.name === 'result' ? 'sr-only' : 'break-all font-mono text-xs'}>
        {comparison.name}
      </h4>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-xs">
        <div className="min-w-0 space-y-1">
          <dt className="text-muted-foreground">Expected</dt>
          <dd className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[13px]">
            {comparison.expected}
          </dd>
        </div>
        <div className="min-w-0 space-y-1">
          <dt className="text-muted-foreground">Actual</dt>
          <dd
            className={
              'max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[13px] ' +
              (comparison.passed ? 'text-success' : 'text-danger')
            }
          >
            {comparison.actual}
          </dd>
        </div>
      </dl>
    </div>
  ))
}

function TestInputs({
  draft,
  compact,
  environments,
}: {
  draft: ActionDraft
  compact: boolean
  environments: ActionTryEnvironment[]
}) {
  const { ownCode, usesPage } = draft

  return (
    <>
      <div hidden={compact} className="space-y-4 empty:hidden">
        {ownCode && draft.definition.outputs.length > 0 && (
          <RuntimePicker
            definition={draft.definition}
            patchDefinition={patch => draft.change(current => ({ ...current, ...patch }))}
          />
        )}
        {usesPage && environments.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <ActionTryTargetFields environments={environments} setTarget={draft.setTarget} target={draft.target} />
          </div>
        )}
        {usesPage && !environments.length && (
          <p className="text-sm text-muted-foreground">
            This action uses the page, so it needs an environment to try it on. <AddEnvironmentLink />
          </p>
        )}
        {ownCode && <ActionExampleFields key={draft.adoptedRevision} draft={draft} />}
      </div>
      {usesPage && (
        <p className="text-xs leading-5 text-muted-foreground">
          It runs on the real page, signed out, so anything it changes there stays changed. It can’t use your files,
          AppraiseJS itself or saved passwords.
        </p>
      )}
    </>
  )
}

function TrialStatus({ item, compact }: { item: ActionTry; compact: boolean }) {
  return (
    <>
      <div className="min-w-0 space-y-1.5">
        <h3 className={item.passed ? 'font-medium text-success' : 'font-medium text-danger'}>
          {compact &&
            (item.passed ? (
              <CircleCheck aria-hidden="true" className="mr-1.5 inline size-4" />
            ) : (
              <CircleX aria-hidden="true" className="mr-1.5 inline size-4" />
            ))}
          {item.name} {item.passed ? 'passed' : 'failed'}
          {item.line ? ` on line ${item.line}` : ''}
        </h3>
        <p className="break-all text-xs text-muted-foreground">
          {(item.durationMs / 1000).toFixed(1)} s{item.url ? `, ended on ${item.url}` : ''}
        </p>
      </div>
    </>
  )
}

function TrialInputs({ inputs }: { inputs: Record<string, unknown> }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <h4 className="text-xs text-muted-foreground">Inputs</h4>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[13px]">
        {Object.entries(inputs).map(([name, value]) => (
          <div key={name} className="flex min-w-0 flex-wrap gap-1.5 [overflow-wrap:anywhere]">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="max-h-36 overflow-auto text-selection">{JSON.stringify(value)}</dd>
          </div>
        ))}
      </dl>
      {!Object.keys(inputs).length && <p className="text-xs">None</p>}
    </div>
  )
}
