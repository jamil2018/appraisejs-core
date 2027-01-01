import Link from 'next/link'
import { ExecutionBadge } from './execution-badge'
import { RunEffects } from './run-effects'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { getQualityJourneyExecution } from '@/services/coordinator/quality-journey-execution-service'
import {
  JourneyExecutionCommand,
  JourneyExecutionStartForm,
  JourneyRerunProposalForm,
  JourneyRunObservationControls,
} from './journey-execution-controls'

type Execution = Awaited<ReturnType<typeof getQualityJourneyExecution>>

function readable(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replaceAll('_', ' ')
}

function permissionTarget(checkpoint: string, environments: Array<{ id: string; name: string }>) {
  const target = /^START_EXECUTION:(.+):(CHROMIUM|FIREFOX|WEBKIT)$/.exec(checkpoint)
  if (!target) return checkpoint
  const environment = environments.find(item => item.id === target[1])
  return `${environment?.name ?? target[1]} · ${readable(target[2]!)}`
}

function CycleRunList({
  cycle,
  targetProjectId,
  scenarioTitles,
}: {
  cycle: Execution['cycles'][number]
  targetProjectId: string
  scenarioTitles: Record<string, string>
}) {
  return (
    <ul className="space-y-2">
      {cycle.testRuns.map((run, index) => (
        <li key={run.testRunId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <Link
            className="app-focus break-all rounded-sm text-info underline underline-offset-4 hover:text-foreground"
            href={`/test-runs/${encodeURIComponent(run.testRunId)}?project=${encodeURIComponent(targetProjectId)}`}
          >
            {run.scenarioRevisionIds?.length
              ? `View test run ${index + 1} · ${run.scenarioRevisionIds.length} scenarios`
              : (scenarioTitles[run.scenarioRevisionId ?? ''] ?? `View test run ${index + 1} and evidence`)}
          </Link>
          <span>
            {run.diagnostic
              ? 'Termination unverified'
              : readable(run.result && run.result !== 'PENDING' ? run.result : run.status)}
          </span>
          {run.diagnostic ? (
            <p role="alert" className="w-full text-destructive">
              Appraise cannot verify ownership of this process. A duplicate launch is blocked; inspect the live run
              before retrying.
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function CycleSummary({ cycle }: { cycle: Execution['cycles'][number] }) {
  if (cycle.status !== 'COMPLETED' || cycle.testRuns.length === 0) return null
  const runs = cycle.testRuns
  const other = runs.filter(run => run.result !== 'PASSED' && run.result !== 'FAILED').length
  return (
    <p className="text-sm font-medium">
      {runs.some(run => run.scenarioRevisionIds?.length) ? 'Test runs · ' : ''}
      {runs.filter(run => run.result === 'PASSED').length} passed · {runs.filter(run => run.result === 'FAILED').length}{' '}
      failed
      {other ? ` · ${other} other outcomes` : ''}
    </p>
  )
}

export function JourneyExecutionStatus({
  execution,
  journeyId,
  targetProjectId,
  stateHash,
  stage,
  capsuleIds,
  environments,
  executionTargets = environments,
  scenarioTitles = {},
}: {
  execution: Execution
  journeyId: string
  targetProjectId: string
  stateHash: string
  stage: string
  capsuleIds: string[]
  environments: Array<{ id: string; name: string }>
  executionTargets?: Array<{ id: string; name: string }>
  scenarioTitles?: Record<string, string>
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {stage === 'TRIAGE' || stage === 'REPORT_REVIEW' ? 'Test results' : 'Run tests'}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {stage === 'AUTOMATION' ? (
          <JourneyExecutionStartForm
            key={JSON.stringify([journeyId, stateHash, executionTargets.map(row => row.id)])}
            journeyId={journeyId}
            stateHash={stateHash}
            capsuleIds={capsuleIds}
            environments={executionTargets}
          />
        ) : null}

        <JourneyExecutionConsentControls
          consents={execution.consents}
          environments={environments}
          journeyId={journeyId}
        />
        {execution.cycles.map(cycle => (
          <section
            key={cycle.id}
            className="space-y-3 rounded-lg border p-3"
            aria-label={`Execution cycle ${cycle.id}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Test run</h3>
              <ExecutionBadge cycle={cycle} />
            </div>
            <p className="text-xs text-muted-foreground">
              {environments.find(environment => environment.id === cycle.environmentId)?.name ?? 'Selected environment'}{' '}
              · {readable(cycle.browserEngine)}
            </p>
            <CycleSummary cycle={cycle} />
            <CycleRunList cycle={cycle} targetProjectId={targetProjectId} scenarioTitles={scenarioTitles} />
            {cycle.evidence.length ? (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer text-xs">Technical details and sealed evidence</summary>
                {cycle.evidence.map(receipt => (
                  <p key={receipt.id} className="mt-1 break-all font-mono text-[11px]">
                    Sealed evidence {receipt.id}: {receipt.receiptHash}
                  </p>
                ))}
              </details>
            ) : null}
            {!(cycle.status === 'COMPLETED' && cycle.evidence.length === cycle.testRuns.length) ? (
              <JourneyRunObservationControls journeyId={journeyId} cycle={cycle} stateHash={stateHash} />
            ) : null}
            {['COMPLETED', 'CANCELLED'].includes(cycle.status) &&
              !cycle.testRuns.some(run => run.diagnostic?.duplicateLaunchPrevented) && (
                <details className="border-t pt-3">
                  <summary className="cursor-pointer text-sm font-medium">Propose a rerun</summary>
                  <JourneyRerunProposalForm
                    journeyId={journeyId}
                    cycleId={cycle.id}
                    evidenceIds={cycle.evidence.map(receipt => receipt.id)}
                    scenarioRevisionIds={[
                      ...new Set(
                        cycle.testRuns.flatMap(
                          run => run.scenarioRevisionIds ?? (run.scenarioRevisionId ? [run.scenarioRevisionId] : []),
                        ),
                      ),
                    ].sort()}
                    scenarioTitles={scenarioTitles}
                  />
                </details>
              )}
          </section>
        ))}
        <JourneyRerunProgress
          proposals={execution.proposals}
          environments={environments}
          journeyId={journeyId}
          stateHash={stateHash}
        />
      </CardContent>
    </Card>
  )
}

export function JourneyExecutionConsentControls({
  consents,
  environments,
  journeyId,
}: {
  consents: Execution['consents']
  environments: Array<{ id: string; name: string }>
  journeyId: string
}) {
  return (
    <>
      {consents
        .filter(consent => ['REQUESTED', 'GRANTED'].includes(consent.status))
        .map(consent => (
          <div
            key={consent.id}
            className={`space-y-2 rounded-lg border p-3 ${consent.status === 'GRANTED' ? 'border-success-border bg-success-surface' : 'border-warning-border bg-warning-surface'}`}
          >
            <h3 className={`text-sm font-medium ${consent.status === 'GRANTED' ? 'text-success' : 'text-warning'}`}>
              {consent.status === 'GRANTED' ? 'Permission granted' : 'Allow these tests to run?'}
            </h3>
            <p className="text-sm">{consent.reason}</p>
            <p className="break-words text-sm">
              {consent.scope.preparedRuntimeCapsuleIds.length}{' '}
              {consent.scope.preparedRuntimeCapsuleIds.length === 1 ? 'test' : 'tests'} on{' '}
              {permissionTarget(consent.scope.checkpoint, environments)}
            </p>
            <RunEffects actions={consent.scope.actions} />
            <details>
              <summary className="cursor-pointer text-xs">Details</summary>
              <p className="text-xs">
                {consent.scope.nativeTarget ? `Native ${readable(consent.scope.nativeTarget)}` : 'Cucumber'}
                {consent.scope.nativePreflight && ' · Typed preflight v1'}
              </p>
              {consent.scope.nativeSourceHashes && (
                <ul aria-label="Retained native source" className="break-all font-mono text-xs">
                  {Object.entries(consent.scope.nativeSourceHashes).map(([id, hash]) => (
                    <li key={id}>
                      {id}: {String(hash)}
                    </li>
                  ))}
                </ul>
              )}
              <p className="break-all text-xs">{consent.scope.actions.join(', ')}</p>
              <p className="break-all font-mono text-xs">{consent.scopeHash}</p>
              <p className="break-all text-xs">{consent.scope.preparedRuntimeCapsuleIds.join(', ')}</p>
            </details>
            <div className="flex flex-wrap gap-2">
              {consent.status === 'REQUESTED' ? (
                <JourneyExecutionCommand
                  action="consent"
                  input={{ journeyId, executionConsentId: consent.id, expectedScopeHash: consent.scopeHash }}
                >
                  Allow these tests
                </JourneyExecutionCommand>
              ) : null}
              <JourneyExecutionCommand
                action="revokeConsent"
                input={{ journeyId, executionConsentId: consent.id, expectedScopeHash: consent.scopeHash }}
              >
                {consent.status === 'GRANTED' ? 'Revoke this consent' : 'Decline'}
              </JourneyExecutionCommand>
            </div>
          </div>
        ))}
    </>
  )
}

export function JourneyRerunProgress({
  proposals,
  environments,
  journeyId,
  stateHash,
}: {
  proposals: Execution['proposals']
  environments: Array<{ id: string; name: string }>
  journeyId: string
  stateHash: string
}) {
  return (
    <>
      {proposals.map(proposal => {
        const selected = proposal.selectedScenarioRevisionIds as string[]
        return (
          <div key={proposal.id} className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-medium">Selective rerun · {proposal.status}</h3>
            <p className="text-sm">{proposal.reason}</p>
            <p className="text-xs">{`${selected.length} ${selected.length === 1 ? 'scenario' : 'scenarios'} selected`}</p>
            <details>
              <summary className="cursor-pointer text-xs">Rerun details</summary>
              <p className="break-all text-xs">{selected.join(', ')}</p>
              <p className="break-all font-mono text-xs text-muted-foreground">Scope: {proposal.proposalHash}</p>
            </details>
            {proposal.status === 'PROPOSED' ? (
              <JourneyExecutionCommand
                action="approve"
                input={{ journeyId, proposalId: proposal.id, expectedProposalHash: proposal.proposalHash }}
              >
                Approve this rerun scope
              </JourneyExecutionCommand>
            ) : null}
            {proposal.status === 'APPROVED' ? (
              <JourneyExecutionStartForm
                journeyId={journeyId}
                stateHash={stateHash}
                capsuleIds={[]}
                environments={environments}
                proposalId={proposal.id}
              />
            ) : null}
          </div>
        )
      })}
    </>
  )
}
