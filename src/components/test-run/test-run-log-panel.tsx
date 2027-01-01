'use client'

import { useEffect, useState } from 'react'

import { LogViewer } from './log-viewer'
import { isTerminalRunStatus } from './log-viewer-status'
import type { TestRunDetailsData } from './test-run-details-helpers'
import { useLiveTestRun } from './test-run-live-provider'

export function TestRunLogPanel({ testRun }: { testRun: TestRunDetailsData }) {
  const { runId, targetProjectId, status, runSummary } = useLiveTestRun(testRun)
  const native = runSummary?.nativeSource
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
          {native && !isTerminalRunStatus(status) ? (
            <div className="space-y-1 text-sm">
              <p>
                Native {native.engine} · {runSummary?.attempt?.state ?? status}
              </p>
              <p className="break-all font-mono text-xs">{native.artifactHash}</p>
              <p>Saved logs will appear here when the run ends.</p>
            </div>
          ) : (
            <LogViewer testRunId={runId} targetProjectId={targetProjectId} status={status} />
          )}
        </div>
      )}
    </details>
  )
}
