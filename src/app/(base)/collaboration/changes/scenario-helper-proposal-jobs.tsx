'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { HelperReview } from '@/services/github-setup/scenario-helper-review'

type JobProposal = {
  revision: string
  previous: string | null
  name: 'verifyRouteAndTitle' | 'confirmRouteAndPageTitle'
  signature: string
  affected: {
    id: string
    title: string
    path: string
    call: string
    diff: { edits: { line: number; text: string }[]; context: string[] }
  }[]
}
type JobHistory = { attempt: string; proposal: JobProposal }[]
type JobActive = { attempt: string; state: string } | null

function nextName(previous?: JobProposal['name']): JobProposal['name'] {
  return previous === 'verifyRouteAndTitle' ? 'confirmRouteAndPageTitle' : 'verifyRouteAndTitle'
}

function startError(status?: string) {
  return status === 'limit'
    ? 'This review has reached its limit of 12 revisions.'
    : 'The proposal changed or another job is active. Reload this review.'
}

function startAllowed(busy: boolean, active: JobActive, name: JobProposal['name'], history: JobHistory) {
  return !busy && !active && name !== history.at(-1)?.proposal.name
}

function startButtonLabel(history: JobHistory) {
  return history.length ? 'Revise proposal' : 'Request shared helper proposal'
}

function queuedAttempt(result: { status?: string; attempt?: string } | null) {
  return result?.status === 'queued' ? result.attempt : null
}

function applyStartResult(
  result: { status?: string; attempt?: string } | null,
  setActive: (active: JobActive) => void,
  setError: (error: string) => void,
) {
  const attempt = queuedAttempt(result)
  if (attempt) setActive({ attempt, state: 'queued' })
  else setError(startError(result?.status))
}

function successfulCancel(status?: string) {
  return status === 'cancelled' || status === 'ready'
}

export function ScenarioHelperProposalJobs({
  helper,
  projectId,
  view,
}: {
  helper: HelperReview
  projectId: string
  view: 'staged' | 'working'
}) {
  const [jobError, setJobError] = useState('')
  const [jobHistory, setJobHistory] = useState<JobHistory>([])
  const [jobActive, setJobActive] = useState<JobActive>(null)
  const [jobBusy, setJobBusy] = useState(false)
  const [jobLoaded, setJobLoaded] = useState(false)
  const [proposedName, setProposedName] = useState<JobProposal['name']>('verifyRouteAndTitle')
  const jobEpoch = useRef(0)

  const postJob = useCallback(
    async (body: Record<string, unknown>) => {
      const response = await fetch(
        '/api/collaboration/scenario-helper-proposal?' + new URLSearchParams({ project: projectId }),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ view, revision: helper.revision, previewHash: helper.previewHash, ...body }),
        },
      )
      return response.json()
    },
    [projectId, view, helper.revision, helper.previewHash],
  )

  const loadJobs = useCallback(
    async (epoch = jobEpoch.current) => {
      const result = await postJob({ action: 'load' }).catch(() => null)
      if (epoch !== jobEpoch.current) return
      if (result?.status !== 'ok') {
        setJobError('Could not load the current helper proposal history. Reload this review.')
        return
      }
      setJobHistory(result.history)
      setJobActive(result.active)
      setJobLoaded(true)
      setJobError('')
      setProposedName(nextName(result.history.at(-1)?.proposal.name))
    },
    [postJob],
  )

  useEffect(() => {
    void loadJobs()
  }, [loadJobs])

  async function generateJob() {
    if (!jobActive) return
    const epoch = jobEpoch.current
    const attempt = jobActive.attempt
    setJobActive({ attempt, state: 'preparing' })
    const result = await postJob({ action: 'advance', attempt }).catch(() => null)
    if (epoch !== jobEpoch.current) return
    await loadJobs(epoch)
    if (!result) setJobError('Proposal preparation was interrupted. Cancel or reload the job.')
  }

  async function startJob() {
    if (!startAllowed(jobBusy, jobActive, proposedName, jobHistory)) return
    const epoch = ++jobEpoch.current
    setJobBusy(true)
    setJobError('')
    const result = await postJob({
      action: 'start',
      previous: jobHistory.at(-1)?.proposal.revision ?? null,
      name: proposedName,
    }).catch(() => null)
    if (epoch !== jobEpoch.current) return
    setJobBusy(false)
    applyStartResult(result, setJobActive, setJobError)
  }

  async function cancelJob(attempt: string) {
    const epoch = ++jobEpoch.current
    setJobBusy(true)
    const result = await postJob({ action: 'cancel', attempt }).catch(() => null)
    if (epoch !== jobEpoch.current) return
    setJobBusy(false)
    await loadJobs(epoch)
    if (!successfulCancel(result?.status)) setJobError('Could not cancel this job. Reload its status.')
  }

  return (
    <section aria-label="Shared helper proposal jobs" className="space-y-3 rounded-lg border p-3">
      <h3 className="font-medium">Shared helper proposal</h3>
      <p className="text-sm text-muted-foreground">
        Prepare a local review draft for the exact approved callers. It does not change approved code or exports.
      </p>
      <ProposalStatus loaded={jobLoaded} error={jobError} reload={() => void loadJobs()} />
      <ProposalHistory history={jobHistory} loaded={jobLoaded} />
      <ActiveProposalJob active={jobActive} busy={jobBusy} generate={generateJob} cancel={cancelJob} />
      <ProposalStarter
        loaded={jobLoaded}
        active={jobActive}
        busy={jobBusy}
        history={jobHistory}
        name={proposedName}
        setName={setProposedName}
        start={startJob}
      />
    </section>
  )
}

function ProposalStatus({ loaded, error, reload }: { loaded: boolean; error: string; reload: () => void }) {
  if (error)
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button variant="outline" onClick={reload}>
          Reload proposal jobs
        </Button>
      </div>
    )
  return loaded ? null : (
    <p role="status" className="text-sm">
      Loading proposal jobs…
    </p>
  )
}

function ProposalHistory({ history, loaded }: { history: JobHistory; loaded: boolean }) {
  if (loaded && history.length === 0) return <p className="text-sm">No proposal revisions yet.</p>
  return history.map(({ attempt, proposal }, index) => (
    <article key={attempt} className="space-y-2 rounded-md border p-2">
      <h4 className="font-medium">
        Revision {index + 1} · {proposal.signature}
      </h4>
      <p className="text-xs text-muted-foreground">{proposal.affected.length} affected callers · local review draft</p>
      <ul className="space-y-2">
        {proposal.affected.map(caller => (
          <li key={caller.id} className="rounded bg-muted/30 p-2 text-xs [overflow-wrap:anywhere]">
            <strong>{caller.title}</strong> · {caller.path}
            <pre className="max-w-full overflow-x-auto">{caller.call}</pre>
          </li>
        ))}
      </ul>
    </article>
  ))
}

function ActiveProposalJob({
  active,
  busy,
  generate,
  cancel,
}: {
  active: JobActive
  busy: boolean
  generate: () => void
  cancel: (attempt: string) => void
}) {
  if (!active) return null
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm">
        Proposal job {active.state}.
      </p>
      {active.state === 'queued' && (
        <Button onClick={generate} disabled={busy}>
          Generate proposal
        </Button>
      )}
      <Button variant="outline" onClick={() => cancel(active.attempt)} disabled={busy}>
        Cancel job
      </Button>
    </div>
  )
}

function ProposalStarter({
  loaded,
  active,
  busy,
  history,
  name,
  setName,
  start,
}: {
  loaded: boolean
  active: JobActive
  busy: boolean
  history: JobHistory
  name: JobProposal['name']
  setName: (name: JobProposal['name']) => void
  start: () => void
}) {
  if (loaded && history.length >= 12) return <p role="status">This review has reached its limit of 12 revisions.</p>
  if (starterUnavailable(loaded, active, history)) return null
  return (
    <div className="space-y-2">
      <label htmlFor="helper-proposal-name" className="block text-sm">
        How callers supply the route and title
      </label>
      <select
        id="helper-proposal-name"
        className="app-focus w-full rounded border bg-background p-2 text-sm"
        value={name}
        onChange={event => setName(event.target.value as JobProposal['name'])}
      >
        <option value="verifyRouteAndTitle">Separate arguments · verifyRouteAndTitle</option>
        <option value="confirmRouteAndPageTitle">Named fields · confirmRouteAndPageTitle</option>
      </select>
      <Button onClick={start} disabled={starterDisabled(busy, name, history)}>
        {startButtonLabel(history)}
      </Button>
    </div>
  )
}

function starterUnavailable(loaded: boolean, active: JobActive, history: JobHistory) {
  return !loaded || Boolean(active) || history.length >= 12
}

function starterDisabled(busy: boolean, name: JobProposal['name'], history: JobHistory) {
  return busy || name === history.at(-1)?.proposal.name
}
