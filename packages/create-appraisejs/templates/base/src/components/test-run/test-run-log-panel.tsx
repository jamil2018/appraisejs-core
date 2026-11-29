'use client'

import { useEffect, useState } from 'react'
import type { TestRunStatus } from '@prisma/client'

import { LogViewer } from './log-viewer'

export function TestRunLogPanel({
  runId,
  projectId,
  status,
}: {
  runId: string
  projectId: string
  status: TestRunStatus
}) {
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
          <LogViewer testRunId={runId} targetProjectId={projectId} status={status} />
        </div>
      )}
    </details>
  )
}
