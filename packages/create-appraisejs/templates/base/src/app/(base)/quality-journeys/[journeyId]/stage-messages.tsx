'use client'

import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { AgentWorking, type AgentWork } from '@/components/agent-activity/agent-activity'
import type { JourneyAgentMessage, JourneyStageActivity } from '@/lib/quality-journey/agent-stages'
import type { QualityJourneyStatusSnapshot } from '@/services/coordinator/quality-journey-query-service'

import type { RunProgress } from '@/lib/test-run/run-progress'

export const StageRunContext = createContext<{
  report: (id: string, progress: RunProgress | null) => void
  shownRunId?: string
} | null>(null)

type Work = [AgentWork, string]
export type StageSignal = 'question' | Work
export const StageSignalContext = createContext<((signal?: StageSignal) => void) | null>(null)
export const StageMessageContext = createContext<{ work?: Work; commentary?: string }>({})

// Child controls can report a more specific task, e.g. a browser checkpoint.
// Use the stage's single status line, or render locally outside the timeline.
export function StageWorking({ kind, children }: { kind: AgentWork; children: string }) {
  const signal = useContext(StageSignalContext)
  useEffect(() => {
    if (!signal) return
    signal([kind, children])
    return () => signal()
  }, [signal, kind, children])
  return signal ? null : <AgentWorking kind={kind}>{children}</AgentWorking>
}

export function useStageQuestion(question: boolean) {
  const signal = useContext(StageSignalContext)
  useEffect(() => {
    if (!question || !signal) return
    signal('question')
    return () => signal()
  }, [signal, question])
}

const completedWork: Record<string, string> = {
  REQUIREMENT_ANALYZER: 'Analyzed requirements',
  SCOUT: 'Reviewed page evidence',
  RESOURCE_EXPLORER: 'Checked reusable steps and locators',
  TEST_SCENARIO_DESIGNER: 'Designed test scenarios',
  AUTOMATOR: 'Prepared test steps',
  TRIAGER: 'Reviewed test results',
}

type Progress = QualityJourneyStatusSnapshot['agentProgress']

// An attempt can appear in the live stream, saved commentary and the lifecycle
// history at once. Match by its scoped ID, not the role (revisions reuse roles).
export function StageMessages({
  messages,
  events,
  progress,
  browsedPages,
  tasks = [],
  runningId,
  work,
  children,
}: {
  messages: JourneyAgentMessage[]
  events: JourneyStageActivity[]
  progress?: Progress
  browsedPages?: number
  tasks?: string[]
  runningId?: string
  work?: Work
  children?: ReactNode
}) {
  const notes = new Map<string, string>()
  for (const message of messages) {
    const text = message.content.trim()
    if (text) notes.set(message.attemptId ?? message.id, text)
  }
  const streamed = progress?.messages?.at(-1)?.trim()
  if (progress && streamed && (progress.active || !notes.has(progress.attemptId)))
    notes.set(progress.attemptId, streamed)
  const rows = new Map<string, string>()

  if (browsedPages)
    rows.set('browser', 'Browsed application · ' + browsedPages + (browsedPages === 1 ? ' page' : ' pages'))
  for (const event of events) {
    if (event.kind === 'completed') rows.set(event.id, completedWork[event.role ?? ''] ?? 'Saved the result')
  }
  if (progress?.events.at(-1) === 'RESULT_RECORDED' && !rows.has(progress.attemptId))
    rows.set(progress.attemptId, completedWork[progress.role ?? ''] ?? 'Saved the result')
  const commentary = runningId ? notes.get(runningId) : undefined
  for (const [id, text] of notes) if (id !== runningId) rows.set(id, text)
  // Collapse generic fallback labels only. Repeated steps are distinct work.
  const unique = new Map<string, { id: string; text: string }>()
  for (const [id, text] of rows) unique.set(text, { id, text })
  const entries = tasks.length ? tasks.map((text, index) => ({ id: 'task-' + index, text })) : [...unique.values()]
  return (
    <div className="min-w-0 space-y-2 text-[13px] leading-5 text-muted-foreground">
      {entries.length > 0 && (
        <ol aria-label="Stage messages" className="max-h-80 space-y-2 overflow-y-auto">
          {entries.map(({ id, text }) => (
            <li key={id} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {text}
            </li>
          ))}
        </ol>
      )}
      <StageMessageContext.Provider value={{ work, commentary }}>
        {children || (work && <AgentWorking kind={work[0]}>{work[1]}</AgentWorking>)}
      </StageMessageContext.Provider>
    </div>
  )
}
