'use client'

import { useContext, useState } from 'react'
import { StageRunContext } from './stage-messages'

import { RunCockpit } from '@/components/test-run/run-cockpit'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type JourneyRunCockpitProps = {
  projectId: string
  runs: Array<{
    testRunId: string
    status: string
    result?: string | null
    diagnostic?: { duplicateLaunchPrevented?: boolean } | null
  }>
}

export function JourneyRunCockpit({ projectId, runs }: JourneyRunCockpitProps) {
  const stageRun = useContext(StageRunContext)
  const [selectedId, setSelectedId] = useState<string>()
  const run =
    runs.find(item => item.testRunId === selectedId) ??
    runs.find(item => item.status === 'RUNNING' || item.status === 'CANCELLING') ??
    runs.find(item => item.result === 'FAILED') ??
    runs[0]
  if (!run) return null
  return (
    <div className="min-w-0 space-y-2">
      {runs.length > 1 && (
        <Select value={run.testRunId} onValueChange={setSelectedId}>
          <SelectTrigger aria-label="Choose test run">
            <SelectValue>{`Test run ${runs.indexOf(run) + 1}`}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {runs.map((item, index) => (
              <SelectItem key={item.testRunId} value={item.testRunId}>
                Test run {index + 1} ·{' '}
                {item.diagnostic?.duplicateLaunchPrevented
                  ? 'termination unverified'
                  : (item.result && item.result !== 'PENDING' ? item.result : item.status).toLowerCase()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <RunCockpit
        key={run.testRunId}
        ownershipUnconfirmed={run.diagnostic?.duplicateLaunchPrevented}
        onProgress={stageRun?.report}
        stepsInStage={stageRun?.shownRunId === run.testRunId}
        runId={run.testRunId}
        projectId={projectId}
        logsHref={`/test-runs/${encodeURIComponent(run.testRunId)}?project=${encodeURIComponent(projectId)}#test-run-logs`}
      />
    </div>
  )
}
