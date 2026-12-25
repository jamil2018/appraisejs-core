'use client'

import Link from 'next/link'
import { useState } from 'react'

import { matchCollaborationEnvironmentsAction } from '@/actions/repository-collaboration/collaboration-actions'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { withProjectScope } from '@/lib/project-scope'
import type { CollaborationExchangeReview } from '@/services/repository-collaboration/exchange-review-service'

import type { CollaborationMutation } from './collaboration-mutation'

type ReviewItem = CollaborationExchangeReview['items'][number]
export type RecordDecision = 'KEEP_LOCAL' | 'USE_INCOMING'

function fieldRows(item: ReviewItem) {
  const labels = [...new Set(item.versions.flatMap(version => version.fields?.map(field => field.label) ?? []))]
  return labels
    .map(label => ({
      label,
      values: item.versions.map(({ version, fields }) => ({
        version,
        value: fields ? (fields.find(field => field.label === label)?.value ?? '') : null,
      })),
    }))
    .filter(row => new Set(row.values.map(entry => entry.value)).size > 1)
}

/** Only the fields that differ, one column per version. */
function VersionComparison({ item }: { item: ReviewItem }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-lg w-full table-fixed text-left text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <th scope="col" className="w-24 py-1 pr-3 font-normal">
              Field
            </th>
            {item.versions.map(({ version }) => (
              <th scope="col" className="py-1 pr-3 font-medium" key={version}>
                {version}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fieldRows(item).map(row => (
            <tr className="border-t align-top" key={row.label}>
              <th scope="row" className="py-2 pr-3 font-normal text-muted-foreground">
                {row.label}
              </th>
              {row.values.map(({ version, value }) => (
                <td className="wrap-anywhere whitespace-pre-line py-2 pr-3" key={version}>
                  {value === null ? (
                    <span className="text-muted-foreground">Not present</span>
                  ) : (
                    value || <span className="text-muted-foreground">Empty</span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function DecisionChoice({
  item,
  value,
  disabled,
  onChange,
}: {
  item: ReviewItem
  value?: RecordDecision
  disabled: boolean
  onChange: (decision: RecordDecision) => void
}) {
  return (
    <fieldset className="flex flex-wrap gap-x-5 gap-y-2 text-sm" disabled={disabled}>
      <legend className="sr-only">Version to use for {item.label}</legend>
      {(['KEEP_LOCAL', 'USE_INCOMING'] as const).map(decision => (
        <label className="flex items-center gap-2" key={decision}>
          <input
            type="radio"
            className="app-focus accent-primary"
            name={item.recordKey}
            checked={value === decision}
            onChange={() => onChange(decision)}
          />
          {decision === 'KEEP_LOCAL' ? 'Keep yours' : 'Use incoming'}
        </label>
      ))}
    </fieldset>
  )
}

export function ExchangeChanges({
  items,
  decisions,
}: {
  items: ReviewItem[]
  decisions?: {
    required: string[]
    chosen: Record<string, RecordDecision>
    disabled: boolean
    onChoose: (recordKey: string, decision: RecordDecision) => void
  }
}) {
  if (!items.length) return null
  const required = new Set(decisions?.required)
  const ordered = [...items].sort(
    (left, right) => Number(required.has(right.recordKey)) - Number(required.has(left.recordKey)),
  )
  return (
    <ul aria-label="Shared test changes" className="divide-y rounded-lg border">
      {ordered.map(item => {
        const decide = required.has(item.recordKey)
        return (
          <li className="space-y-3 p-3" key={item.recordKey}>
            <details open={decide || items.length <= 3 || undefined}>
              <summary className="app-focus cursor-pointer rounded text-sm">
                <span className="font-medium first-letter:uppercase">{item.label}</span>{' '}
                <span className="text-muted-foreground">· {item.changedBy}</span>
              </summary>
              <div className="mt-2">
                <VersionComparison item={item} />
              </div>
            </details>
            {decide && decisions ? (
              <DecisionChoice
                item={item}
                value={decisions.chosen[item.recordKey]}
                disabled={decisions.disabled}
                onChange={decision => decisions.onChoose(item.recordKey, decision)}
              />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

export function EnvironmentMatching({
  projectId,
  operationId,
  environments,
  mutation,
}: {
  projectId: string
  operationId: string
  environments: NonNullable<CollaborationExchangeReview['environments']>
  mutation: CollaborationMutation
}) {
  const [selected, setSelected] = useState<Record<string, string>>({})
  const chosen = environments.shared.map(({ portableId }) => selected[portableId]).filter(Boolean)
  const complete = chosen.length === environments.shared.length && new Set(chosen).size === chosen.length
  const submit = () =>
    mutation.run(() =>
      matchCollaborationEnvironmentsAction({
        targetProjectId: projectId,
        operationId,
        idempotencyKey: crypto.randomUUID(),
        matches: environments.shared.map(({ portableId }) => {
          const local = environments.local.find(environment => environment.id === selected[portableId])!
          return { portableId, localEnvironmentId: local.id, expectedScopeVersion: local.scopeVersion }
        }),
      }),
    )
  return (
    <div className="space-y-3 rounded-lg border p-3" role="group" aria-labelledby="match-environments-heading">
      <div>
        <h3 className="text-sm font-medium" id="match-environments-heading">
          Match shared environments
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Only environment names are shared. Addresses and credentials stay on each engineer&apos;s machine, so choose
          which of your environments each shared name means.
        </p>
      </div>
      {environments.shared.map(({ portableId, name }) => (
        <div className="grid gap-2 sm:grid-cols-2 sm:items-center" key={portableId}>
          <Label htmlFor={portableId}>{name}</Label>
          <NativeSelect
            id={portableId}
            value={selected[portableId] ?? ''}
            disabled={mutation.pending}
            onChange={event => setSelected(current => ({ ...current, [portableId]: event.target.value }))}
          >
            <option value="">Choose your environment</option>
            {environments.local.map(environment => (
              <option key={environment.id} value={environment.id}>
                {environment.name} ({environment.baseUrl})
              </option>
            ))}
          </NativeSelect>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!complete || mutation.pending} onClick={submit}>
          Match and prepare receive again
        </Button>
        <Link
          className="app-focus rounded text-sm text-primary underline underline-offset-4"
          href={withProjectScope('/environments/create', projectId)}
        >
          Create an environment
        </Link>
      </div>
    </div>
  )
}

function When({ at }: { at: Date | string | null }) {
  if (!at) return null
  const date = new Date(at)
  return (
    <time className="text-muted-foreground" dateTime={date.toISOString()} suppressHydrationWarning>
      {' '}
      · {date.toLocaleString()}
    </time>
  )
}

/** Keeps the three kinds of evidence apart: what Git recorded, what an agent wrote, and what a person decided here. */
export function ExchangeProvenance({ review }: { review: CollaborationExchangeReview }) {
  const { commits, proposedBy, decision, direction } = review
  if (!commits.length && !proposedBy && !decision && !direction) return null
  return (
    <dl aria-label="Who did what" className="space-y-3 text-sm">
      {commits.length ? (
        <div>
          <dt className="text-muted-foreground">
            Incoming commits. Author names are as recorded in Git, not verified.
          </dt>
          <dd>
            <ul className="mt-1 space-y-1">
              {commits.map(commit => (
                <li className="wrap-anywhere" key={commit.revision}>
                  <span className="font-mono text-xs">{commit.revision.slice(0, 8)}</span> {commit.recordedAuthor}:{' '}
                  {commit.subject}
                  <When at={commit.recordedAt} />
                </li>
              ))}
            </ul>
          </dd>
        </div>
      ) : null}
      {direction ? (
        <div>
          <dt className="text-muted-foreground">Your direction to the agent</dt>
          <dd className="wrap-anywhere whitespace-pre-line">{direction}</dd>
        </div>
      ) : null}
      {proposedBy ? (
        <div>
          <dt className="text-muted-foreground">Resolution written by an agent, under the name it gave</dt>
          <dd className="wrap-anywhere">
            {proposedBy.agent}
            <When at={proposedBy.at} />
          </dd>
        </div>
      ) : null}
      {decision ? (
        <div>
          <dt className="text-muted-foreground">{decision.rejected ? 'Rejected' : 'Decided'} by a person</dt>
          <dd>
            {decision.through === 'app'
              ? 'In this AppraiseJS workspace'
              : 'With a one-time receipt from this workspace'}
            . The workspace does not identify who.
            <When at={decision.at} />
          </dd>
        </div>
      ) : null}
    </dl>
  )
}

const runResults = { PASSED: 'Passed since', FAILED: 'Failed since' } as const

export function AffectedTests({
  projectId,
  tests,
}: {
  projectId: string
  tests: CollaborationExchangeReview['tests']
}) {
  if (!tests.length) return null
  return (
    <div className="space-y-2 rounded-lg border p-3" role="group" aria-labelledby="affected-tests-heading">
      <h3 className="text-sm font-medium" id="affected-tests-heading">
        Run the affected tests
      </h3>
      <p className="text-sm text-muted-foreground">
        Combining changes does not show that they agree with each other or with the product. Run every test that either
        side changed.
      </p>
      <ul className="space-y-1 text-sm">
        {tests.map(test => (
          <li className="flex flex-wrap justify-between gap-x-3" key={test.name}>
            <span className="wrap-anywhere">{test.name}</span>
            <span className={test.result === 'FAILED' ? 'text-danger' : 'text-muted-foreground'}>
              {test.result ? runResults[test.result] : 'Not run since'}
            </span>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="outline"
        nativeButton={false}
        render={<Link href={withProjectScope('/test-runs/create', projectId)} />}
      >
        Create test run
      </Button>
    </div>
  )
}
