'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import {
  cancelCollaborationAction,
  connectCollaborationAction,
  createCollaborationHandoffAction,
  decideCollaborationAction,
  decideDivergentCollaborationProposalAction,
  issueCollaborationAuthorityReceiptAction,
  executeCollaborationAction,
  prepareCollaborationAction,
  recoverCollaborationFilesystemAction,
  retryCollaborationRemoteCheckAction,
  updateCollaborationPolicyAction,
} from '@/actions/repository-collaboration/collaboration-actions'
import { Button } from '@/components/ui/button'
import { CollaborationReviewCard } from '@/components/collaboration/collaboration-review-card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type {
  CollaborationOperationReview,
  readCollaborationBinding,
} from '@/services/repository-collaboration/query-service'
import type { ActionResponse } from '@/types/form/actionHandler'

type Status = NonNullable<Awaited<ReturnType<typeof readCollaborationBinding>>>
type ActiveOperation = CollaborationOperationReview
type Mutation = ReturnType<typeof useCollaborationMutation>

function useCollaborationMutation() {
  const router = useRouter()
  const [message, setMessage] = useState<string>()
  const [pending, startTransition] = useTransition()
  const run = (operation: () => Promise<ActionResponse>, onSuccess?: (data: ActionResponse['data']) => void) => {
    startTransition(async () => {
      const response = await operation()
      setMessage(response.success ? 'Saved.' : (response.error ?? 'The operation failed.'))
      if (response.success) onSuccess?.(response.data)
      // A blocked preparation can still have persisted an operation.
      router.refresh()
    })
  }
  return { message, pending, run }
}

function MutationMessage({ message }: { message?: string }) {
  return message ? (
    <p role="status" className="text-sm text-muted-foreground">
      {message}
    </p>
  ) : null
}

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
          Publishing stages the current local snapshot. Receiving fetches and pins the configured tracked branch before
          preparing a review.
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

function DecisionButtons({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  const [receipt, setReceipt] = useState<{ token: string; request: unknown; expiresAt: string }>()
  if (operation.state !== 'WAITING_FOR_DECISION' || !operation.preparedDigest || !operation.reviewItems.length)
    return null
  const review = {
    kind: 'RECORDS' as const,
    targetProjectId: projectId,
    operationId: operation.id,
    intent: operation.intent,
    expectedVersion: operation.version,
    preparedDigest: operation.preparedDigest,
    reviewItems: operation.reviewItems,
  }
  const issue = (decision: 'KEEP_LOCAL' | 'USE_INCOMING') =>
    mutation.run(
      () =>
        issueCollaborationAuthorityReceiptAction({
          action: 'DECIDE',
          targetProjectId: projectId,
          operationId: operation.id,
          expectedVersion: operation.version,
          preparedDigest: operation.preparedDigest,
          decisions: operation.reviewItems.map(item => ({ recordKey: item.recordKey, decision })),
        }),
      data => setReceipt(data as { token: string; request: unknown; expiresAt: string }),
    )
  return (
    <div className="space-y-2">
      <CollaborationReviewCard
        pending={mutation.pending}
        review={review}
        onDecision={decision => {
          if (decision !== 'KEEP_LOCAL' && decision !== 'USE_INCOMING') return
          mutation.run(() =>
            decideCollaborationAction({
              targetProjectId: projectId,
              operationId: operation.id,
              expectedVersion: operation.version,
              preparedDigest: operation.preparedDigest,
              decisions: operation.reviewItems.map(item => ({ recordKey: item.recordKey, decision })),
            }),
          )
        }}
      />
      <div className="flex flex-wrap gap-2">
        {(['KEEP_LOCAL', 'USE_INCOMING'] as const).map(decision => (
          <Button
            key={`receipt-${decision}`}
            disabled={mutation.pending}
            variant="secondary"
            onClick={() => issue(decision)}
          >
            Create CLI receipt: {decision === 'KEEP_LOCAL' ? 'keep local' : 'use incoming'}
          </Button>
        ))}
      </div>
      {receipt ? (
        <div className="rounded-md border p-3 text-sm" aria-live="polite">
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
      ) : null}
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
        A worker proposed a resolution for the tracked changes. To request another proposal, reject this one and prepare
        a fresh receive from Changes.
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
      Execute accepted operation
    </Button>
  )
}

function RecoveryButton({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  if (operation.state !== 'BLOCKED') return null
  return (
    <Button
      disabled={mutation.pending}
      variant="outline"
      onClick={() =>
        mutation.run(() =>
          recoverCollaborationFilesystemAction({ targetProjectId: projectId, operationId: operation.id }),
        )
      }
    >
      Recover filesystem boundary
    </Button>
  )
}

function HandoffPanel({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  const [handoff, setHandoff] = useState<{ token: string; bootstrap: string; expiresAt: string }>()
  const copy = async () => {
    if (!handoff) return
    await navigator.clipboard.writeText(handoff.bootstrap)
  }
  return (
    <div className="space-y-2 border-t pt-3">
      {!handoff ? (
        <Button
          disabled={mutation.pending}
          onClick={() =>
            mutation.run(
              () => createCollaborationHandoffAction({ targetProjectId: projectId, operationId: operation.id }),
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

function CancelButton({
  projectId,
  operation,
  mutation,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
}) {
  if (['COMPLETED', 'CANCELLED', 'SUPERSEDED'].includes(operation.state)) return null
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

function ActiveOperationPanel({
  projectId,
  operation,
  mutation,
  exact,
}: {
  projectId: string
  operation: ActiveOperation
  mutation: Mutation
  exact: boolean
}) {
  const terminal = ['COMPLETED', 'CANCELLED', 'SUPERSEDED', 'FAILED'].includes(operation.state)
  return (
    <section className="app-surface min-w-0 space-y-3 rounded-xl p-4" aria-labelledby="active-operation-heading">
      <div>
        <h2 className="font-semibold" id="active-operation-heading">
          {exact ? 'Selected operation' : 'Active operation'}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {operation.intent.toLowerCase()} · {operation.state.toLowerCase().replaceAll('_', ' ')} ·{' '}
          {operation.changeCount} reviewed records
        </p>
        {operation.guidance ? (
          <p role="status" className="mt-2 text-sm">
            {operation.guidance}
          </p>
        ) : null}
        {exact ? <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{operation.id}</p> : null}
      </div>
      {operation.reviewItems.length ? (
        <DecisionButtons projectId={projectId} operation={operation} mutation={mutation} />
      ) : null}
      <DivergentProposalDecisionButtons projectId={projectId} operation={operation} mutation={mutation} />
      <ExecutionButton projectId={projectId} operation={operation} mutation={mutation} />
      <RecoveryButton projectId={projectId} operation={operation} mutation={mutation} />
      {!terminal ? (
        <details>
          <summary className="app-focus cursor-pointer rounded text-sm">Operation recovery and agent handoff</summary>
          <div className="space-y-3 pt-2">
            {operation.intent === 'RECONCILE' && ['QUEUED', 'PREPARING'].includes(operation.state) ? (
              <HandoffPanel projectId={projectId} operation={operation} mutation={mutation} />
            ) : null}
            <CancelButton projectId={projectId} operation={operation} mutation={mutation} />
          </div>
        </details>
      ) : null}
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
  exact = false,
}: {
  projectId: string
  operation: ActiveOperation | null
  exact?: boolean
}) {
  const mutation = useCollaborationMutation()
  return (
    <div className="space-y-4">
      {operation ? (
        <ActiveOperationPanel projectId={projectId} operation={operation} mutation={mutation} exact={exact} />
      ) : null}
      {!exact ? (
        operation ? (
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
