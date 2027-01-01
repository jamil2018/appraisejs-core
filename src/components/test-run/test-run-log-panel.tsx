'use client'

import { useEffect, useState } from 'react'

import { LogViewer } from './log-viewer'
import { isTerminalRunStatus } from './log-viewer-status'
import type { TestRunDetailsData } from './test-run-details-helpers'
import { useLiveTestRun } from './test-run-live-provider'

function cancelledWithoutLogs(run: TestRunDetailsData) {
  return (
    run.status === 'CANCELLED' &&
    run.intent === 'QUALITY_JOURNEY' &&
    run.hasRuntimeCapsule === false &&
    run.runSummary?.attempt === null &&
    !run.runSummary.nativeSource
  )
}

function RunLogContent({ run }: { run: TestRunDetailsData }) {
  const { status, runSummary } = run
  if (status === 'QUEUED') return <p>Waiting for the run to start.</p>
  const native = runSummary?.nativeSource
  if (native && !isTerminalRunStatus(status)) {
    return (
      <div className="space-y-1 text-sm">
        <p>
          Native {native.engine} · {runSummary?.attempt?.state ?? status}
        </p>
        <p className="break-all font-mono text-xs">{native.artifactHash}</p>
        <p>Saved logs will appear here when the run ends.</p>
      </div>
    )
  }
  if (cancelledWithoutLogs(run)) return <p>This cancelled Journey has no recorded execution logs.</p>
  return <LogViewer testRunId={run.runId} targetProjectId={run.targetProjectId} status={status} />
}

export function TestRunLogPanel({ testRun }: { testRun: TestRunDetailsData }) {
  const run = useLiveTestRun(testRun)
  const { status } = run
  const [open, setOpen] = useState(status === 'RUNNING' || status === 'CANCELLING')

  useEffect(() => {
    const reveal = () => {
      if (window.location.hash === '#test-run-logs') setOpen(true)
    }
    queueMicrotask(reveal)
    window.addEventListener('hashchange', reveal)
    return () => window.removeEventListener('hashchange', reveal)
  }, [])

  return (
    <details
      className="rounded-xl border border-border bg-card"
      id="test-run-logs"
      onToggle={event => setOpen(event.currentTarget.open)}
      open={open}
    >
      <summary className="app-focus cursor-pointer rounded-xl px-4 py-3 text-sm font-medium">Technical logs</summary>
      {open && (
        <div className="border-t border-border p-3">
          <RunLogContent run={run} />
        </div>
      )}
    </details>
  )
}
