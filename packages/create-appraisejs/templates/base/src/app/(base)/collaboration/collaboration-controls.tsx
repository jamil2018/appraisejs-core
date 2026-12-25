'use client'

import { useState, type ReactNode } from 'react'

import {
  allowCollaborationPermissionsAction,
  cancelCollaborationAction,
  connectCollaborationAction,
  createCollaborationHandoffAction,
  decideCollaborationAction,
  decideDivergentCollaborationProposalAction,
  issueCollaborationAuthorityReceiptAction,
  executeCollaborationAction,
  prepareCollaborationAction,
  resolveDivergentCollaborationAction,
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

export function prepareExchange(projectId: string, intent: 'PUBLISH' | 'RECEIVE') {
  return prepareCollaborationAction({ targetProjectId: projectId, intent, idempotencyKey: crypto.randomUUID() })
}

/** The Sync button covers the usual path. This stays for preparing again, or when a count cannot be read. */
function PreparationPanel({ projectId, mutation }: { projectId: string; mutation: Mutation }) {
  return (
    <details>
      <summary className="app-focus cursor-pointer rounded px-2 py-1 text-sm">Prepare manually</summary>
      <div className="mt-2 space-y-3 px-2">
        <p className="text-sm text-muted-foreground">
          Receive brings in your team&apos;s shared tests. Publish sends yours. Each prepares a review first and changes
          nothing until you accept it.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={mutation.pending}
            variant="outline"
            size="sm"
            onClick={() => mutation.run(() => prepareExchange(projectId, 'PUBLISH'))}
          >
            Prepare publication
          </Button>
          <Button
            disabled={mutation.pending}
            variant="outline"
            size="sm"
            onClick={() => mutation.run(() => prepareExchange(projectId, 'RECEIVE'))}
          >
            Prepare receive
          </Button>
        </div>
      </div>
    </details>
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

type ChosenDecision = { recordKey: string; decision: RecordDecision }

function choiceIntro(count: number) {
  if (count === 0) return 'Neither of you changed the same thing, so both sides are kept.'
  const [subject, them] = count === 1 ? ['One change needs', 'it'] : [`${count} changes need`, 'them']
  return `${subject} your choice. Nothing is applied until you make ${them}. To combine both versions, keep yours, edit it, then publish.`
}

/** One explicit choice for each record that both sides changed. Nothing is preselected. */
function RecordDecisions({
  operation,
  items,
  mutation,
  applyLabel,
  onApply,
  children,
}: {
  operation: ActiveOperation
  items: CollaborationExchangeReview['items']
  mutation: Mutation
  applyLabel: string
  onApply: (decisions: ChosenDecision[]) => void
  children?: (decisions: ChosenDecision[], complete: boolean) => ReactNode
}) {
  const [chosen, setChosen] = useState<Record<string, RecordDecision>>({})
  const [confirmed, setConfirmed] = useState(false)
  const required = operation.reviewItems.map(item => item.recordKey)
  const decisions = required.flatMap(recordKey => {
    const decision = chosen[recordKey]
    return decision ? [{ recordKey, decision }] : []
  })
  const complete = decisions.length === required.length
  const choose = (recordKey: string, decision: RecordDecision) =>
    setChosen(current => ({ ...current, [recordKey]: decision }))
  return (
    <div className="space-y-3">
      <p className="text-sm">{choiceIntro(required.length)}</p>
      <ExchangeChanges items={items} decisions={{ required, chosen, disabled: mutation.pending, onChoose: choose }} />
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          checked={confirmed}
          disabled={mutation.pending}
          onCheckedChange={checked => setConfirmed(checked === true)}
        />
        <span>I reviewed these changes.</span>
      </label>
      <Button disabled={!complete || !confirmed || mutation.pending} onClick={() => onApply(decisions)}>
        {applyLabel}
      </Button>
      {children?.(decisions, complete)}
    </div>
  )
}

function CliDecision({
  request,
  complete,
  mutation,
}: {
  request: Record<string, unknown>
  complete: boolean
  mutation: Mutation
}) {
  const [receipt, setReceipt] = useState<Receipt>()
  return (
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
  )
}

function operationRequest(projectId: string, operation: ActiveOperation) {
  return {
    targetProjectId: projectId,
    operationId: operation.id,
    expectedVersion: operation.version,
    preparedDigest: operation.preparedDigest,
  }
}

function ReceiveDecisions({
  projectId,
  operation,
  items,
  mutation,
}: PanelProps & { items: CollaborationExchangeReview['items'] }) {
  const request = operationRequest(projectId, operation)
  return (
    <RecordDecisions
      operation={operation}
      items={items}
      mutation={mutation}
      applyLabel="Apply choices"
      onApply={decisions => mutation.run(() => decideCollaborationAction({ ...request, decisions }))}
    >
      {(decisions, complete) => (
        // A receipt names exact choices, so changing one starts over.
        <CliDecision
          key={JSON.stringify(decisions)}
          request={{ ...request, decisions }}
          complete={complete}
          mutation={mutation}
        />
      )}
    </RecordDecisions>
  )
}

function DivergentProposalDecisionButtons({
  projectId,
  operation,
  mutation,
  proposedByAgent,
}: PanelProps & { proposedByAgent: boolean }) {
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
        {proposedByAgent
          ? 'An agent proposed a resolution. Compare the Proposed column with both sides before you accept it.'
          : 'This is the resolution from your choices. It was checked but not accepted yet.'}{' '}
        To start over, reject this and receive again.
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

type Permission = CollaborationExchangeReview['missingPermissions'][number]

function permissionList(permissions: Permission[]) {
  return permissions
    .map(permission => permission.toLowerCase())
    .join(', ')
    .replace(/, ([^,]+)$/, ' and $1')
}

const executionVerb: Record<ActiveOperation['intent'], string> = {
  PUBLISH: 'publish changes',
  RECEIVE: 'apply received changes',
  RECONCILE: 'apply accepted changes',
  UNDO: 'undo changes',
}

function executionLabel(operation: ActiveOperation, review: CollaborationExchangeReview) {
  const verb = review.unpushedCommit ? 'finish publishing' : executionVerb[operation.intent]
  const missing = review.missingPermissions
  if (missing.length) return `Allow ${permissionList(missing)}, then ${verb}`
  return verb.charAt(0).toUpperCase() + verb.slice(1)
}

/** Says what is missing where it is needed. Allowing is always a press that names each permission. */
export function PermissionNotice({ missing }: { missing: Permission[] }) {
  if (!missing.length) return null
  const one = missing.length === 1
  return (
    <p className="text-sm">
      This needs the {permissionList(missing)} {one ? 'permission, which is' : 'permissions, which are'} off for this
      project. If you allow {one ? 'it, it stays' : 'them, they stay'} on until you turn {one ? 'it' : 'them'} off in
      Repository.
    </p>
  )
}

function CommitMessage({
  value,
  disabled,
  onChange,
}: {
  value: string
  disabled: boolean
  onChange: (v: string) => void
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="commit-message">Commit message</Label>
      <Textarea
        id="commit-message"
        className="font-mono text-xs"
        rows={Math.min(12, value.split('\n').length + 1)}
        maxLength={5000}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
        aria-describedby="commit-message-help"
      />
      <p className="text-sm text-muted-foreground" id="commit-message-help">
        AppraiseJS adds one line that names this operation.
      </p>
    </div>
  )
}

function isAccepted(operation: ActiveOperation) {
  return operation.state === 'READY' && Boolean(operation.preparedDigest) && Boolean(operation.acceptedDigest)
}

function ExecutionButton({
  projectId,
  operation,
  review,
  mutation,
}: PanelProps & { review: CollaborationExchangeReview }) {
  const { commitMessage: generated, missingPermissions: missing } = review
  const [message, setMessage] = useState(generated)
  return (
    <div className="space-y-3">
      {message !== null ? <CommitMessage value={message} disabled={mutation.pending} onChange={setMessage} /> : null}
      <PermissionNotice missing={missing} />
      <Button
        disabled={mutation.pending || message?.trim() === ''}
        onClick={() =>
          mutation.run(() =>
            executeCollaborationAction({
              ...operationRequest(projectId, operation),
              allow: missing.length ? missing : undefined,
              commitMessage: message === null || message === generated ? undefined : message,
            }),
          )
        }
      >
        {executionLabel(operation, review)}
      </Button>
    </div>
  )
}

function InterruptedStep({
  projectId,
  operation,
  review,
  mutation,
}: PanelProps & { review: CollaborationExchangeReview }) {
  const missing = review.missingPermissions
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>{review.interrupted}</p>
      {review.unpushedCommit ? (
        <p className="text-muted-foreground">
          Commit <span className="font-mono text-xs">{review.unpushedCommit.slice(0, 8)}</span> is in your checkout.
        </p>
      ) : null}
      <PermissionNotice missing={missing} />
      <Button
        disabled={mutation.pending || !operation.preparedDigest}
        variant="outline"
        onClick={() =>
          mutation.run(() =>
            executeCollaborationAction({
              ...operationRequest(projectId, operation),
              ...(missing.length ? { allow: missing } : {}),
            }),
          )
        }
      >
        {missing.length ? `Allow ${permissionList(missing)}, then try again` : 'Check and try again'}
      </Button>
      <p className="text-muted-foreground">This never repeats a commit or push that already happened.</p>
    </div>
  )
}

/** A permission changed since this was prepared. Preparing again costs one press and shows the review again. */
function PrepareAgain({ projectId, operation, mutation }: PanelProps) {
  const intent = operation.intent === 'PUBLISH' ? 'PUBLISH' : 'RECEIVE'
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>Repository permissions changed after this was prepared, so it cannot run. Nothing was changed.</p>
      <Button
        disabled={mutation.pending}
        onClick={() =>
          mutation.run(async () => {
            const cancelled = await cancelCollaborationAction({ targetProjectId: projectId, operationId: operation.id })
            return cancelled.success ? prepareExchange(projectId, intent) : cancelled
          })
        }
      >
        Prepare again
      </Button>
    </div>
  )
}

/** Choices are made after the permissions, because allowing one refreshes the review. */
function AllowFirst({ projectId, operation, review, mutation }: PanelProps & { review: CollaborationExchangeReview }) {
  const missing = review.missingPermissions
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <PermissionNotice missing={missing} />
      <Button
        disabled={mutation.pending}
        onClick={() =>
          mutation.run(() =>
            allowCollaborationPermissionsAction({ ...operationRequest(projectId, operation), allow: missing }),
          )
        }
      >
        Allow {permissionList(missing)}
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

/** READY without an accepted digest is a resolution that was interrupted before it was accepted. */
function isOpenReconciliation(operation: ActiveOperation) {
  if (operation.intent !== 'RECONCILE' || !operation.preparedDigest) return false
  return operation.state === 'QUEUED' || (operation.state === 'READY' && !operation.acceptedDigest)
}

function ReconcileChoices({ review, ...props }: PanelProps & { review: CollaborationExchangeReview }) {
  const { projectId, operation, mutation } = props
  return (
    <div className="space-y-4">
      <p className="text-sm">
        You and a teammate both committed new shared tests. Choose what to keep. AppraiseJS then creates a merge commit
        with your Git identity, updates your tests and pushes to the tracked branch.
      </p>
      <RecordDecisions
        operation={operation}
        items={review.items}
        mutation={mutation}
        applyLabel="Resolve and publish"
        onApply={decisions =>
          mutation.run(() =>
            resolveDivergentCollaborationAction({ ...operationRequest(projectId, operation), decisions }),
          )
        }
      />
      {operation.state === 'QUEUED' ? (
        <details className="rounded-lg border p-3" open={Boolean(review.direction) || undefined}>
          <summary className="app-focus cursor-pointer rounded text-sm">Ask an agent instead</summary>
          <div className="mt-3">
            <HandoffPanel {...props} savedDirection={review.direction} />
          </div>
        </details>
      ) : null}
    </div>
  )
}

function needsRecordDecision(operation: ActiveOperation) {
  return (
    operation.intent !== 'RECONCILE' &&
    operation.state === 'WAITING_FOR_DECISION' &&
    Boolean(operation.preparedDigest) &&
    operation.reviewItems.length > 0
  )
}

/** Archive and restore reviews reuse these decisions without a Git source. */
function needsProposalDecision(operation: ActiveOperation) {
  return operation.intent === 'RECONCILE' && operation.state === 'WAITING_FOR_DECISION' && Boolean(operation.proposal)
}

/** The choice an operation waits for, once every permission it needs is on. */
function WaitingChoice({ review, ...props }: PanelProps & { review: CollaborationExchangeReview }) {
  const { operation } = props
  if (review.missingPermissions.length) {
    return (
      <>
        <ExchangeChanges items={review.items} />
        <AllowFirst {...props} review={review} />
      </>
    )
  }
  if (isOpenReconciliation(operation)) {
    return <ReconcileChoices key={operation.version} {...props} review={review} />
  }
  if (needsRecordDecision(operation)) {
    return <ReceiveDecisions key={operation.version} {...props} items={review.items} />
  }
  return (
    <>
      <ExchangeChanges items={review.items} />
      <DivergentProposalDecisionButtons {...props} proposedByAgent={Boolean(review.proposedBy)} />
    </>
  )
}

/** The comparison, plus the one decision or action this operation is waiting for. */
function OperationReview({ review, ...props }: PanelProps & { review: CollaborationExchangeReview }) {
  const { operation } = props
  if (review.environments) {
    return (
      <EnvironmentMatching
        projectId={props.projectId}
        operationId={operation.id}
        environments={review.environments}
        mutation={props.mutation}
      />
    )
  }
  if (
    !review.prepareAgain &&
    [isOpenReconciliation, needsRecordDecision, needsProposalDecision].some(waits => waits(operation))
  ) {
    return <WaitingChoice {...props} review={review} />
  }
  return (
    <>
      <ExchangeChanges items={review.items} />
      {review.prepareAgain ? <PrepareAgain {...props} /> : null}
      {!review.prepareAgain && isAccepted(operation) ? (
        <ExecutionButton key={operation.id} {...props} review={review} />
      ) : null}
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
      {review.interrupted ? <InterruptedStep {...props} review={review} /> : null}
      <AffectedTests projectId={props.projectId} tests={review.tests} />
    </>
  )
}

function OperationBody({ review, ...props }: PanelProps & { review: CollaborationExchangeReview | null }) {
  return (
    <>
      {review ? (
        <>
          <OperationNotices {...props} review={review} />
          <OperationReview {...props} review={review} />
          <ExchangeProvenance review={review} />
        </>
      ) : null}
      <CancelButton {...props} />
    </>
  )
}

/** A finished exchange folds away, unless its tests still have to run. */
function LastOperation({ review, ...props }: PanelProps & { review: CollaborationExchangeReview | null }) {
  const untested = review?.tests.some(test => test.result === null)
  return (
    <details className="rounded-lg border p-3" open={untested || undefined}>
      <summary className="app-focus cursor-pointer rounded text-sm">
        <span className="font-medium">Last operation</span>{' '}
        <span className="text-muted-foreground">· {operationSummary(props.operation, review)}</span>
      </summary>
      <div className="mt-3 space-y-4">
        <OperationBody {...props} review={review} />
      </div>
    </details>
  )
}

function ActiveOperationPanel({
  review,
  exact,
  ...props
}: PanelProps & { review: CollaborationExchangeReview | null; exact: boolean }) {
  const { operation } = props
  if (!exact && isTerminal(operation)) return <LastOperation {...props} review={review} />
  return (
    <section className="min-w-0 space-y-4 rounded-lg border p-3 sm:p-4" aria-labelledby="active-operation-heading">
      <div>
        <h3 className="font-semibold" id="active-operation-heading">
          {exact ? 'Selected operation' : 'Active operation'}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">{operationSummary(operation, review)}</p>
        {exact ? <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{operation.id}</p> : null}
      </div>
      <OperationBody {...props} review={review} />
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
      {!exact ? <PreparationPanel projectId={projectId} mutation={mutation} /> : null}
      <MutationMessage message={mutation.message} />
    </div>
  )
}
