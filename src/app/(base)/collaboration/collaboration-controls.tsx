'use client'

import { useState } from 'react'

import {
  cancelCollaborationAction,
  connectCollaborationAction,
  createCollaborationHandoffAction,
  decideCollaborationAction,
  decideDivergentCollaborationProposalAction,
  issueCollaborationAuthorityReceiptAction,
  executeCollaborationAction,
  prepareCollaborationAction,
  recoverCollaborationAction,
  retryCollaborationRemoteCheckAction,
  updateCollaborationPolicyAction,
} from '@/actions/repository-collaboration/collaboration-actions'
import { Button } from '@/components/ui/button'
import { CollaborationReviewCard } from '@/components/collaboration/collaboration-review-card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type {
  CollaborationOperationReview,
  readCollaborationBinding,
} from '@/services/repository-collaboration/query-service'
import type { CollaborationExchangeReview } from '@/services/repository-collaboration/exchange-review-service'

import { MutationMessage, useCollaborationMutation, type CollaborationMutation } from './collaboration-mutation'
import {
  AffectedTests,
  EnvironmentMatching,
  ExchangeChanges,
  ExchangeProvenance,
  type RecordDecision,
} from './exchange-review'

type Status = NonNullable<Awaited<ReturnType<typeof readCollaborationBinding>>>
type ActiveOperation = CollaborationOperationReview
type Mutation = CollaborationMutation

type RepositoryDefaults = { branch: string; remote: string }

function RepositoryField({
  name,
  label,
  value,
  onChange,
}: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const invalid = value.trim().length > 255
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        required
        value={value}
        onChange={event => onChange(event.target.value)}
        aria-invalid={invalid}
        aria-describedby={invalid ? name + '-error' : undefined}
      />
      {invalid && (
        <p className="text-sm text-danger" role="alert" id={name + '-error'}>
          {label} must be 255 characters or fewer.
        </p>
      )}
    </div>
  )
}

function ConnectForm({
  projectId,
  mutation,
  defaults,
}: {
  projectId: string
  mutation: Mutation
  defaults?: RepositoryDefaults
}) {
  const [trackedBranch, setTrackedBranch] = useState(defaults?.branch ?? '')
  const [remoteName, setRemoteName] = useState(defaults?.remote ?? '')
  return (
    <section className="app-surface min-w-0 space-y-4 rounded-xl p-4" aria-labelledby="connect-heading">
      <div>
        <h2 className="font-semibold" id="connect-heading">
          Connect collaboration agent
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Bind this project root to one tracked branch. Observe and prepare permissions start enabled.
        </p>
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <RepositoryField
          name="trackedBranch"
          label="Tracked branch"
          value={trackedBranch}
          onChange={setTrackedBranch}
        />
        <RepositoryField name="remoteName" label="Remote" value={remoteName} onChange={setRemoteName} />
      </div>
      <Button
        disabled={
          mutation.pending || [trackedBranch, remoteName].some(value => !value.trim() || value.trim().length > 255)
        }
        onClick={() =>
          mutation.run(() => connectCollaborationAction({ targetProjectId: projectId, trackedBranch, remoteName }))
        }
        type="button"
      >
        {mutation.pending ? 'Connecting…' : 'Connect'}
      </Button>
      <MutationMessage message={mutation.message} />
    </section>
  )
}

function PermissionPanel({ projectId, status, mutation }: { projectId: string; status: Status; mutation: Mutation }) {
  return (
    <section className="app-surface min-w-0 space-y-3 rounded-xl p-4" aria-labelledby="permissions-heading">
      <div>
        <h2 className="font-semibold" id="permissions-heading">
          Standing permissions
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Mutation permissions remain off until you enable them here.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {status.grants.map(grant => (
          <label
            className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-sm"
            key={grant.permission}
          >
            <Checkbox
              checked={grant.enabled}
              disabled={mutation.pending}
              onCheckedChange={checked =>
                mutation.run(() =>
                  updateCollaborationPolicyAction({
                    targetProjectId: projectId,
                    changes: { [grant.permission]: checked === true },
                  }),
                )
              }
            />
            {grant.permission.toLowerCase().replaceAll('_', ' ')}
          </label>
        ))}
      </div>
    </section>
  )
}

function ConnectionDiagnostics({ connection }: { connection: Status['connection'] }) {
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-muted-foreground">Mode</dt>
        <dd className="mt-1 font-medium">{connection.mode.replaceAll('_', ' ')}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Native wake</dt>
        <dd className="mt-1">{connection.nativeWakeSupported ? 'Verified' : 'Not available'}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Observed capabilities</dt>
        <dd className="mt-1">
          {connection.observedCapabilities.length ? connection.observedCapabilities.join(', ') : 'None'}
        </dd>
      </div>
    </dl>
  )
}

function ConnectionPanel({ projectId, status, mutation }: { projectId: string; status: Status; mutation: Mutation }) {
  const { connection } = status
  return (
    <section className="app-surface min-w-0 space-y-3 rounded-xl p-4" aria-labelledby="connection-mode-heading">
      <div>
        <h2 className="font-semibold" id="connection-mode-heading">
          Agent connection
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {connection.workerAvailable
            ? 'A registered worker is currently available for queued collaboration work.'
            : 'No worker is currently available. Continue with agent creates one prepared, single-use handoff token.'}
        </p>
      </div>
      {status.remoteAuthRepairRequired ? (
        <div className="rounded-md border border-warning-border bg-warning-surface p-3 text-sm">
          <p>Repository authentication needs repair before automatic checks can resume.</p>
          <Button
            className="mt-2 h-auto min-h-8 max-w-full whitespace-normal text-left"
            disabled={mutation.pending}
            onClick={() => mutation.run(() => retryCollaborationRemoteCheckAction({ targetProjectId: projectId }))}
            type="button"
            variant="outline"
          >
            Retry remote check after repairing credentials
          </Button>
        </div>
      ) : null}
    </section>
  )
}

function PreparationPanel({ projectId, mutation }: { projectId: string; mutation: Mutation }) {
  const preparePublication = () =>
    mutation.run(() =>
      prepareCollaborationAction({
        targetProjectId: projectId,
        intent: 'PUBLISH',
        idempotencyKey: crypto.randomUUID(),
      }),
    )
  const prepareReceive = () =>
    mutation.run(() =>
      prepareCollaborationAction({
        targetProjectId: projectId,
        intent: 'RECEIVE',
        idempotencyKey: crypto.randomUUID(),
      }),
    )
  return (
    <section className="app-surface min-w-0 space-y-4 rounded-xl p-4" aria-labelledby="prepare-heading">
      <div>
        <h2 className="font-semibold" id="prepare-heading">
          Prepare synchronization
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Receive brings in your team&apos;s shared tests. Publish sends yours. Each prepares a review first and changes
          nothing until you accept it.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={mutation.pending} onClick={preparePublication}>
          Prepare publication
        </Button>
        <Button disabled={mutation.pending} variant="outline" onClick={prepareReceive}>
          Prepare receive
        </Button>
      </div>
    </section>
  )
}

type Receipt = { token: string; request: unknown; expiresAt: string }

function ReceiptPanel({ receipt }: { receipt: Receipt }) {
  return (
    <div className="mt-2 rounded-md border p-3 text-sm" aria-live="polite">
      <p>
        One-action receipt; copy it directly to the CLI header before{' '}
        <time dateTime={receipt.expiresAt}>{receipt.expiresAt}</time>.
      </p>
      <code className="mt-2 block break-all" data-testid="authority-receipt-token">
        {receipt.token}
      </code>
      <Button
        className="mt-2"
        size="sm"
        type="button"
        variant="outline"
        onClick={() => void navigator.clipboard.writeText(receipt.token)}
      >
        Copy receipt
      </Button>
      <pre className="mt-2 overflow-x-auto text-xs">{JSON.stringify(receipt.request, null, 2)}</pre>
    </div>
  )
}

/** One explicit choice for each record that both sides changed. Nothing is preselected. */
function RecordDecisions({
  projectId,
  operation,
  items,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  items: CollaborationExchangeReview['items']
  mutation: Mutation
}) {
  const [chosen, setChosen] = useState<Record<string, RecordDecision>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [receipt, setReceipt] = useState<Receipt>()
  const required = operation.reviewItems.map(item => item.recordKey)
  const complete = required.every(key => chosen[key])
  const request = {
    targetProjectId: projectId,
    operationId: operation.id,
    expectedVersion: operation.version,
    preparedDigest: operation.preparedDigest,
    decisions: required.map(recordKey => ({ recordKey, decision: chosen[recordKey] })),
  }
  const choose = (recordKey: string, decision: RecordDecision) => {
    setChosen(current => ({ ...current, [recordKey]: decision }))
    setReceipt(undefined)
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {required.length === 1 ? 'One change needs' : `${required.length} changes need`} your choice. Nothing is applied
        until you make {required.length === 1 ? 'it' : 'them'}. To combine both versions, keep yours, edit it, then
        publish.
      </p>
      <ExchangeChanges items={items} decisions={{ required, chosen, disabled: mutation.pending, onChoose: choose }} />
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          checked={confirmed}
          disabled={mutation.pending}
          onCheckedChange={checked => setConfirmed(checked === true)}
        />
        <span>I reviewed these changes.</span>
      </label>
      <Button
        disabled={!complete || !confirmed || mutation.pending}
        onClick={() => mutation.run(() => decideCollaborationAction(request))}
      >
        Apply choices
      </Button>
      <details>
        <summary className="app-focus cursor-pointer rounded text-sm">Decide from the CLI instead</summary>
        <Button
          className="mt-2"
          size="sm"
          disabled={!complete || mutation.pending}
          variant="secondary"
          onClick={() =>
            mutation.run(
              () => issueCollaborationAuthorityReceiptAction({ action: 'DECIDE', ...request }),
              data => setReceipt(data as Receipt),
            )
          }
        >
          Create CLI receipt for these choices
        </Button>
        {receipt ? <ReceiptPanel receipt={receipt} /> : null}
      </details>
    </div>
  )
}

function DivergentProposalDecisionButtons({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  if (
    operation.intent !== 'RECONCILE' ||
    operation.state !== 'WAITING_FOR_DECISION' ||
    !operation.preparedDigest ||
    !operation.proposal
  )
    return null
  const proposal = operation.proposal
  const decide = (decision: 'ACCEPT' | 'REJECT') =>
    mutation.run(() =>
      decideDivergentCollaborationProposalAction({
        targetProjectId: projectId,
        operationId: operation.id,
        expectedVersion: operation.version,
        preparedDigest: operation.preparedDigest,
        reviewDigest: proposal.digest,
        decision,
      }),
    )
  return (
    <div className="space-y-2" aria-label="Divergent proposal decision">
      <p className="text-sm text-muted-foreground">
        An agent proposed a resolution. Compare the Proposed column with both sides before you accept it. To ask for
        another one, reject this and prepare receive again.
      </p>
      <details>
        <summary className="app-focus cursor-pointer rounded text-sm">Verified proposal details</summary>
        <dl className="mt-2 grid gap-2 break-all text-xs">
          <div>
            <dt>Incoming revision</dt>
            <dd className="font-mono">{proposal.source ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Local revision</dt>
            <dd className="font-mono">{proposal.target ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Proposed snapshot</dt>
            <dd className="font-mono">{proposal.snapshot ?? 'Unavailable'}</dd>
          </div>
        </dl>
      </details>
      <CollaborationReviewCard
        pending={mutation.pending}
        review={{
          kind: 'DIVERGENT',
          targetProjectId: projectId,
          operationId: operation.id,
          intent: 'RECONCILE',
          expectedVersion: operation.version,
          preparedDigest: operation.preparedDigest,
          reviewDigest: proposal.digest,
          reviewItems: [],
        }}
        onDecision={decision => {
          if (decision === 'ACCEPT' || decision === 'REJECT') decide(decision)
        }}
      />
    </div>
  )
}

const executionLabel: Record<ActiveOperation['intent'], string> = {
  PUBLISH: 'Publish changes',
  RECEIVE: 'Apply received changes',
  RECONCILE: 'Apply accepted changes',
  UNDO: 'Undo changes',
}

function ExecutionButton({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  if (operation.state !== 'READY' || !operation.preparedDigest || !operation.acceptedDigest) return null
  return (
    <Button
      disabled={mutation.pending}
      onClick={() =>
        mutation.run(() =>
          executeCollaborationAction({
            targetProjectId: projectId,
            operationId: operation.id,
            expectedVersion: operation.version,
            preparedDigest: operation.preparedDigest,
          }),
        )
      }
    >
      {executionLabel[operation.intent]}
    </Button>
  )
}

function InterruptedStep({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>
        A step started and has not reported a result. If nothing is running any more, check what it finished. The check
        never repeats a commit or push that already happened.
        {operation.intent === 'PUBLISH'
          ? ' If a teammate pushed first, your commit is still in your checkout. Prepare receive to reconcile it.'
          : null}
      </p>
      <Button
        disabled={mutation.pending}
        variant="outline"
        onClick={() =>
          mutation.run(() => recoverCollaborationAction({ targetProjectId: projectId, operationId: operation.id }))
        }
      >
        Check interrupted step
      </Button>
    </div>
  )
}

function HandoffPanel({
  projectId,
  operation,
  mutation,
  savedDirection,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
  savedDirection?: string | null
}) {
  const [handoff, setHandoff] = useState<{ token: string; bootstrap: string; expiresAt: string }>()
  const [direction, setDirection] = useState(savedDirection ?? '')
  const copy = async () => {
    if (!handoff) return
    await navigator.clipboard.writeText(handoff.bootstrap)
  }
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="agent-direction">Direction for the agent</Label>
        <Textarea
          id="agent-direction"
          value={direction}
          maxLength={2000}
          disabled={mutation.pending || Boolean(handoff)}
          onChange={event => setDirection(event.target.value)}
          aria-describedby="agent-direction-help"
        />
        <p className="text-sm text-muted-foreground" id="agent-direction-help">
          Say which requirement is correct and what to keep from each side. The agent only proposes a resolution. You
          review it here before anything changes.
        </p>
      </div>
      {!handoff ? (
        <Button
          disabled={mutation.pending}
          onClick={() =>
            mutation.run(
              () =>
                createCollaborationHandoffAction({
                  targetProjectId: projectId,
                  operationId: operation.id,
                  ...(direction.trim() ? { direction } : {}),
                }),
              data => {
                const value = data as Partial<{ token: string; bootstrap: string; expiresAt: string }> | undefined
                if (value?.token && value.bootstrap && value.expiresAt) {
                  setHandoff({ token: value.token, bootstrap: value.bootstrap, expiresAt: value.expiresAt })
                }
              },
            )
          }
          variant="outline"
        >
          Continue with agent
        </Button>
      ) : (
        <div className="space-y-2 rounded-md bg-muted/40 p-3 text-sm">
          <p>
            Single-use handoff token (expires <time dateTime={handoff.expiresAt}>{handoff.expiresAt}</time>):
          </p>
          <code className="block break-all rounded bg-background p-2 text-xs">{handoff.token}</code>
          <Button onClick={copy} size="sm" type="button" variant="outline">
            Copy prepared handoff
          </Button>
          <p className="text-muted-foreground">This prepares a handoff only; it does not wake or launch an agent.</p>
        </div>
      )}
    </div>
  )
}

function isTerminal(operation: ActiveOperation) {
  return ['COMPLETED', 'CANCELLED', 'SUPERSEDED', 'FAILED'].includes(operation.state)
}

function CancelButton({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  if (isTerminal(operation)) return null
  return (
    <Button
      disabled={mutation.pending}
      onClick={() =>
        mutation.run(() => cancelCollaborationAction({ targetProjectId: projectId, operationId: operation.id }))
      }
      type="button"
      variant="ghost"
    >
      Cancel operation
    </Button>
  )
}

const intentLabel: Record<ActiveOperation['intent'], string> = {
  PUBLISH: 'Publish',
  RECEIVE: 'Receive',
  RECONCILE: 'Reconcile',
  UNDO: 'Undo',
}

function operationSummary(operation: ActiveOperation, review: CollaborationExchangeReview | null) {
  const count = review?.items.length ?? operation.changeCount
  const state = operation.state.toLowerCase().replaceAll('_', ' ')
  return `${intentLabel[operation.intent]} · ${state} · ${count} ${count === 1 ? 'change' : 'changes'}`
}

type PanelProps = { projectId: string; operation: ActiveOperation; mutation: Mutation }

function ReconcileHandoff({ review, ...props }: PanelProps & { review: CollaborationExchangeReview | null }) {
  if (props.operation.intent !== 'RECONCILE' || !['QUEUED', 'PREPARING'].includes(props.operation.state)) return null
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <p className="text-sm">
        You and the tracked branch both committed new shared tests, so Git cannot fast-forward. Compare the versions,
        then ask an agent for a resolution that keeps what is right from each side.
      </p>
      <HandoffPanel {...props} savedDirection={review?.direction} />
    </div>
  )
}

/** The comparison, plus the one decision or action this operation is waiting for. */
function OperationReview({ review, ...props }: PanelProps & { review: CollaborationExchangeReview | null }) {
  const { projectId, operation, mutation } = props
  if (review?.environments) {
    return (
      <EnvironmentMatching
        projectId={projectId}
        operationId={operation.id}
        environments={review.environments}
        mutation={mutation}
      />
    )
  }
  const items = review?.items ?? []
  const decide =
    operation.state === 'WAITING_FOR_DECISION' && Boolean(operation.preparedDigest) && operation.reviewItems.length > 0
  if (decide && operation.intent !== 'RECONCILE') {
    return <RecordDecisions key={operation.version} {...props} items={items} />
  }
  return (
    <>
      <ExchangeChanges items={items} />
      <ReconcileHandoff {...props} review={review} />
      <DivergentProposalDecisionButtons {...props} />
      <ExecutionButton {...props} />
    </>
  )
}

/** Why the operation stopped, what it needs, and which tests to run again. */
function OperationNotices({ review, ...props }: PanelProps & { review: CollaborationExchangeReview }) {
  return (
    <>
      {review.guidance ? (
        <p role="status" className="text-sm">
          {review.guidance}
        </p>
      ) : null}
      {review.interrupted ? <InterruptedStep {...props} /> : null}
      <AffectedTests projectId={props.projectId} tests={review.tests} />
    </>
  )
}

function ActiveOperationPanel({
  projectId,
  operation,
  review,
  mutation,
  exact,
}: PanelProps & { review: CollaborationExchangeReview | null; exact: boolean }) {
  const props = { projectId, operation, mutation }
  return (
    <section className="app-surface min-w-0 space-y-4 rounded-xl p-4" aria-labelledby="active-operation-heading">
      <div>
        <h2 className="font-semibold" id="active-operation-heading">
          {exact ? 'Selected operation' : isTerminal(operation) ? 'Last operation' : 'Active operation'}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{operationSummary(operation, review)}</p>
        {exact ? <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{operation.id}</p> : null}
      </div>
      {review ? <OperationNotices {...props} review={review} /> : null}
      <OperationReview {...props} review={review} />
      {review ? <ExchangeProvenance review={review} /> : null}
      <CancelButton {...props} />
    </section>
  )
}

export function RepositoryControls({
  projectId,
  status,
  defaults,
}: {
  projectId: string
  status: Status | null
  defaults?: RepositoryDefaults
}) {
  const mutation = useCollaborationMutation()
  return status ? (
    <div className="space-y-4">
      <ConnectionPanel projectId={projectId} status={status} mutation={mutation} />
      <MutationMessage message={mutation.message} />
      <details className="app-surface min-w-0 rounded-xl p-4">
        <summary className="app-focus cursor-pointer rounded text-sm font-medium">
          Advanced permissions and diagnostics
        </summary>
        <div className="mt-3 space-y-4">
          <ConnectionDiagnostics connection={status.connection} />
          <PermissionPanel projectId={projectId} status={status} mutation={mutation} />
        </div>
      </details>
    </div>
  ) : (
    <ConnectForm projectId={projectId} mutation={mutation} defaults={defaults} />
  )
}

export function ChangesControls({
  projectId,
  operation,
  review = null,
  exact = false,
}: {
  projectId: string
  operation: ActiveOperation | null
  review?: CollaborationExchangeReview | null
  exact?: boolean
}) {
  const mutation = useCollaborationMutation()
  const settled = operation?.state === 'COMPLETED'
  return (
    <div className="space-y-4">
      {operation ? (
        <ActiveOperationPanel
          projectId={projectId}
          operation={operation}
          review={review}
          mutation={mutation}
          exact={exact}
        />
      ) : null}
      {!exact ? (
        operation && !settled ? (
          <details>
            <summary className="app-focus cursor-pointer rounded px-2 py-1 text-sm">Prepare another operation</summary>
            <div className="mt-2">
              <PreparationPanel projectId={projectId} mutation={mutation} />
            </div>
          </details>
        ) : (
          <PreparationPanel projectId={projectId} mutation={mutation} />
        )
      ) : null}
      <MutationMessage message={mutation.message} />
    </div>
  )
}
