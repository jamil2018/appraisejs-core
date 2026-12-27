'use client'

import { useId, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { qualityJourneyExecutionAction } from '../quality-journey-execution-actions'
import { retryDiscoveryState } from './retry-discovery-state'
import { JourneyEnvironmentSelect } from './journey-environment-select'

type Action = Parameters<typeof qualityJourneyExecutionAction>[0]

export function JourneyExecutionCommand({
  action,
  input,
  children,
}: {
  action: Action
  input: Record<string, unknown>
  children: React.ReactNode
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [requestKey] = useState(() => crypto.randomUUID())
  return (
    <div>
      <Button
        disabled={pending}
        size="sm"
        variant="outline"
        onClick={() =>
          startTransition(async () => {
            setError(null)
            try {
              const result = await qualityJourneyExecutionAction(action, {
                ...input,
                ...(['consent', 'revokeConsent', 'approve'].includes(action) ? {} : { idempotencyKey: requestKey }),
              })
              if (!result.success) setError(result.error ?? 'The request could not complete. Refresh and retry.')
              router.refresh()
            } catch {
              setError('Appraise could not confirm this request. Check the recorded run before retrying.')
            }
          })
        }
      >
        {pending ? 'Working…' : children}
      </Button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function JourneyRunObservationControls({
  journeyId,
  cycle,
  stateHash,
}: {
  journeyId: string
  cycle: { id: string; status: string; retryDiscovery?: string }
  stateHash: string
}) {
  const retry = retryDiscoveryState(cycle.retryDiscovery)
  return (
    <div className="flex flex-wrap gap-2">
      {retry && (
        <div className="w-full space-y-2 text-sm" role="status">
          {retry === 'retryPermission' ? (
            <>
              <p>
                The retry is queued. Allow Appraise to revisit the approved pages and repeat the selected browser
                actions once for discovery, then run the tests if the checks still match.
              </p>
              <JourneyExecutionCommand
                action="rediscover"
                input={{ journeyId, cycleId: cycle.id, expectedStateHash: stateHash }}
              >
                Allow discovery and run retry
              </JourneyExecutionCommand>
            </>
          ) : retry === 'retryChecking' ? (
            'Checking the approved pages before the retry.'
          ) : retry === 'retryUnknown' ? (
            'Appraise cannot confirm whether discovery finished. Review the latest checkpoint and verify the outcome of any browser action before continuing.'
          ) : (
            <p>
              Discovery stopped before the tests started. Review the latest checkpoint and check whether any browser
              action took effect. Choose <strong>Cancel run</strong> before requesting fresh approval.
            </p>
          )}
        </div>
      )}
      <JourneyExecutionCommand action="reconcile" input={{ journeyId, cycleId: cycle.id }}>
        Check for results
      </JourneyExecutionCommand>
      {['RESERVED', 'RUNNING', 'CANCELLING'].includes(cycle.status) && (
        <JourneyExecutionCommand
          key={`${cycle.id}:${stateHash}`}
          action="cancel"
          input={{
            journeyId,
            cycleId: cycle.id,
            expectedStateHash: stateHash,
            reason: 'User requested cancellation.',
          }}
        >
          {cycle.status === 'CANCELLING' ? 'Finish cancelling' : 'Cancel run'}
        </JourneyExecutionCommand>
      )}
    </div>
  )
}

export function JourneyExecutionStartForm({
  journeyId,
  stateHash,
  capsuleIds,
  environments,
  proposalId,
}: {
  journeyId: string
  stateHash: string
  capsuleIds: string[]
  proposalId?: string
  environments: Array<{ id: string; name: string }>
}) {
  const environmentControlId = useId()
  const [environmentId, setEnvironmentId] = useState(environments[0]?.id ?? '')
  if (!capsuleIds.length && !proposalId)
    return (
      <p className="text-sm text-muted-foreground">
        Execution becomes available when all approved scenarios are materialized.
      </p>
    )
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1">
        <Label htmlFor={environmentControlId}>Execution environment</Label>
        <JourneyEnvironmentSelect
          controlId={environmentControlId}
          environments={environments}
          value={environmentId}
          onValueChange={setEnvironmentId}
        />
      </div>
      {environmentId ? (
        <JourneyExecutionCommand
          key={`${environmentId}:${stateHash}`}
          action={proposalId ? 'rerun' : 'start'}
          input={{
            journeyId,
            expectedStateHash: stateHash,
            ...(proposalId ? { proposalId } : { preparedRuntimeCapsuleIds: [...capsuleIds].sort() }),
            environmentId,
            browserEngine: 'CHROMIUM',
          }}
        >
          {proposalId ? 'Start approved rerun' : 'Run tests'}
        </JourneyExecutionCommand>
      ) : (
        <p className="text-sm">Add a target environment before execution.</p>
      )}
    </div>
  )
}

export function JourneyRerunProposalForm({
  journeyId,
  cycleId,
  evidenceIds,
  scenarioRevisionIds,
  scenarioTitles = {},
}: {
  journeyId: string
  cycleId: string
  evidenceIds: string[]
  scenarioRevisionIds: string[]
  scenarioTitles?: Record<string, string>
}) {
  const [selected, setSelected] = useState<string[]>(scenarioRevisionIds)
  const [reason, setReason] = useState('')
  if (!evidenceIds.length) return null
  return (
    <div className="space-y-3 pt-3">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Select scenarios for a rerun proposal</legend>
        {scenarioRevisionIds.map((id, index) => (
          <label key={id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(id)}
              onChange={event =>
                setSelected(current =>
                  event.target.checked ? [...current, id] : current.filter(value => value !== id),
                )
              }
            />
            {scenarioTitles[id] ?? `Scenario ${index + 1}`}
          </label>
        ))}
      </fieldset>
      <Label htmlFor={`rerun-reason-${cycleId}`}>Reason for rerun</Label>
      <Input
        id={`rerun-reason-${cycleId}`}
        value={reason}
        maxLength={8000}
        onChange={event => setReason(event.target.value)}
      />
      {selected.length && reason.trim() ? (
        <JourneyExecutionCommand
          key={`${selected.join(':')}:${reason}`}
          action="propose"
          input={{
            journeyId,
            sourceCycleId: cycleId,
            sourceEvidenceReceiptIds: [...evidenceIds].sort(),
            selectedScenarioRevisionIds: [...selected].sort(),
            reason,
          }}
        >
          Propose selected rerun
        </JourneyExecutionCommand>
      ) : null}
    </div>
  )
}
