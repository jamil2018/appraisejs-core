'use client'

import { ArrowDown, ArrowUp, GitBranch, RefreshCw } from 'lucide-react'

import {
  executeCollaborationAction,
  retryCollaborationRemoteCheckAction,
} from '@/actions/repository-collaboration/collaboration-actions'
import { Button } from '@/components/ui/button'
import type { CollaborationOperationReview } from '@/services/repository-collaboration/query-service'
import type {
  CollaborationSyncOverview,
  UnfinishedPush,
} from '@/services/repository-collaboration/sync-overview-service'

import { PermissionNotice, prepareExchange } from './collaboration-controls'
import { MutationMessage, useCollaborationMutation, type CollaborationMutation } from './collaboration-mutation'

type Operation = Pick<CollaborationOperationReview, 'intent' | 'state' | 'decisionCount'>

type SyncStep =
  | { kind: 'open'; label: string }
  | { kind: 'finish'; label: string; push: UnfinishedPush }
  | { kind: 'receive' | 'publish'; label: string }
  | { kind: 'none'; note: string }

const counted = (verb: string, count: number | null) => (count ? `${verb} ${count}` : verb)

/** An operation that waits for the engineer. A blocked one explains itself and does not hold up the next step. */
function openOperation(operation: Operation | null): SyncStep | null {
  if (!operation || ['BLOCKED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED', 'FAILED'].includes(operation.state)) return null
  const { intent, decisionCount: conflicts, state } = operation
  if (conflicts > 0 && ['QUEUED', 'WAITING_FOR_DECISION'].includes(state)) {
    return { kind: 'open', label: `Resolve ${conflicts} ${conflicts === 1 ? 'conflict' : 'conflicts'}` }
  }
  return { kind: 'open', label: intent === 'PUBLISH' ? 'Review publish' : 'Review receive' }
}

function remoteStep({ relation, incoming, tracked }: CollaborationSyncOverview): SyncStep | null {
  if (relation === 'behind' || relation === 'diverged' || (relation === 'equal' && incoming)) {
    return { kind: 'receive', label: counted('Receive', incoming) }
  }
  if (relation !== 'ahead') return null
  return { kind: 'none', note: `Your checkout has commits that are not on ${tracked}. Push them with Git.` }
}

export function nextSyncStep(overview: CollaborationSyncOverview, operation: Operation | null): SyncStep {
  const { checkedOutBranch, trackedBranch, tracked, unfinished, relation, outgoing } = overview
  if (!relation) return { kind: 'none', note: `Check now to compare your checkout with ${tracked}.` }
  if (checkedOutBranch !== trackedBranch) {
    const current = checkedOutBranch ? `on ${checkedOutBranch}` : 'not on a branch'
    return { kind: 'none', note: `Your checkout is ${current}. Switch to ${trackedBranch} to sync.` }
  }
  if (unfinished && relation === 'ahead') return { kind: 'finish', label: 'Finish publishing', push: unfinished }
  const step = openOperation(operation) ?? remoteStep(overview)
  if (step) return step
  if (outgoing === null) return { kind: 'none', note: 'Your changes could not be counted. Prepare manually instead.' }
  return outgoing
    ? { kind: 'publish', label: counted('Publish', outgoing) }
    : { kind: 'none', note: `You are up to date with ${tracked}.` }
}

function MainButton({
  projectId,
  step,
  mutation,
}: {
  projectId: string
  step: SyncStep
  mutation: CollaborationMutation
}) {
  if (step.kind === 'none') return null
  if (step.kind === 'open') {
    return (
      <Button nativeButton={false} render={<a href="#active-operation-heading" />}>
        {step.label}
      </Button>
    )
  }
  const run = () => {
    if (step.kind !== 'finish') return prepareExchange(projectId, step.kind === 'publish' ? 'PUBLISH' : 'RECEIVE')
    const { operationId, version, preparedDigest, missing } = step.push
    return executeCollaborationAction({
      targetProjectId: projectId,
      operationId,
      expectedVersion: version,
      preparedDigest,
      ...(missing.length ? { allow: missing } : {}),
    })
  }
  return (
    <Button disabled={mutation.pending} onClick={() => mutation.run(run)}>
      {step.kind === 'finish' && step.push.missing.length ? 'Allow and finish publishing' : step.label}
    </Button>
  )
}

function Count({ icon: Icon, label, value }: { icon: typeof ArrowDown; label: string; value: number | null }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon className="size-3.5" aria-hidden="true" />
      {value ?? 'Unknown'} {label}
    </span>
  )
}

function LastChecked({ overview }: { overview: CollaborationSyncOverview }) {
  if (!overview.lastCheckedAt) return <span>Not checked yet</span>
  const at = new Date(overview.lastCheckedAt)
  return (
    <span>
      {overview.lastCheckFailed ? 'Last check failed ' : 'Checked '}
      <time dateTime={at.toISOString()} suppressHydrationWarning>
        {at.toLocaleString()}
      </time>
    </span>
  )
}

function StepNote({ step, overlapping }: { step: SyncStep; overlapping: number }) {
  if (step.kind === 'none') return <p className="text-sm">{step.note}</p>
  if (step.kind === 'receive' && overlapping > 0) {
    return (
      <p className="text-sm">
        {overlapping} of these {overlapping === 1 ? 'is something you also changed' : 'are things you also changed'}.
        You choose which version to keep before anything is applied.
      </p>
    )
  }
  if (step.kind !== 'finish') return null
  return (
    <div className="space-y-2 text-sm">
      <p>
        Commit <span className="font-mono text-xs">{step.push.commit.slice(0, 8)}</span> with {step.push.changes}{' '}
        {step.push.changes === 1 ? 'change' : 'changes'} is in your checkout but was not pushed.
      </p>
      <PermissionNotice missing={step.push.missing} />
    </div>
  )
}

/** Where this project stands, and the one thing to do next. */
export function SyncHeader({
  projectId,
  overview,
  operation,
}: {
  projectId: string
  overview: CollaborationSyncOverview
  operation: Operation | null
}) {
  const mutation = useCollaborationMutation()
  const step = nextSyncStep(overview, operation)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="wrap-anywhere">{overview.tracked}</span>
          </p>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <Count icon={ArrowDown} label="incoming" value={overview.incoming} />
            <Count icon={ArrowUp} label="outgoing" value={overview.outgoing} />
            <LastChecked overview={overview} />
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={mutation.pending}
            onClick={() => mutation.run(() => retryCollaborationRemoteCheckAction({ targetProjectId: projectId }))}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" /> Check now
          </Button>
          <MainButton projectId={projectId} step={step} mutation={mutation} />
        </div>
      </div>
      {overview.needsRepair ? (
        <p role="alert" className="text-sm">
          Git could not sign in to the remote, so automatic checks are paused. Repair your Git credentials, then check
          now.
        </p>
      ) : null}
      <StepNote step={step} overlapping={overview.overlapping} />
      <MutationMessage message={mutation.message} />
    </div>
  )
}
