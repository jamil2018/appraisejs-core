'use client'

import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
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
export const StageMessageContext = createContext<{ work?: Work }>({})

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
  RESOURCE_EXPLORER: 'Checked actions and locators',
  TEST_SCENARIO_DESIGNER: 'Designed test scenarios',
  AUTOMATOR: 'Prepared test steps',
  TRIAGER: 'Reviewed test results',
}

type Progress = QualityJourneyStatusSnapshot['agentProgress']

/** One thing that was done, such as a test step. Shown small, between the messages. */
export type StageTask = { text: string; failed?: boolean }

function StageTasks({ tasks, live }: { tasks: StageTask[]; live: boolean }) {
  // Keep the latest work in view while it happens. Afterwards only a failure needs to stay open.
  const short = tasks.length <= 3
  const shown = short ? tasks : live ? tasks.slice(-2) : tasks.filter(task => task.failed).slice(0, 3)
  const folded = tasks.filter(task => !shown.includes(task))
  const rows = (items: StageTask[]) =>
    items.map(task => (
      <li key={tasks.indexOf(task)} className="flex items-start gap-2">
        {task.failed ? (
          <X aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        ) : (
          <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">{task.text}</span>
      </li>
    ))
  return (
    <div className="space-y-1 text-xs leading-[18px] text-muted-foreground">
      {folded.length > 0 && (
        <details className="group/tasks">
          <summary className="app-focus flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="size-3.5 group-open/tasks:rotate-90" />
            {folded.length} {shown.length ? 'more ' : ''}
            {folded.length === 1 ? 'step' : 'steps'}
          </summary>
          <ol className="space-y-1 pt-1">{rows(folded)}</ol>
        </details>
      )}
      {shown.length > 0 && <ol className="space-y-1">{rows(shown)}</ol>}
    </div>
  )
}

type Entry = { id: string; text: string } | { id: string; tasks: StageTask[] }
type Said = { id: string; attempt: string; text: string }

// An attempt can appear in the live stream and in saved messages at once, so match by its scoped ID,
// not the role (revisions reuse roles). The stream can be a moment ahead of the saved messages.
function spokenMessages(messages: JourneyAgentMessage[], progress?: Progress) {
  const said: Said[] = messages.map(message => ({
    id: message.id,
    attempt: message.attemptId ?? message.id,
    text: message.content.trim(),
  }))
  for (const text of progress?.messages ?? []) {
    if (progress && !said.some(item => item.attempt === progress.attemptId && item.text === text))
      said.push({ id: progress.attemptId + ':' + text, attempt: progress.attemptId, text })
  }
  return said.filter(item => item.text)
}

// Journeys from before agents explained themselves still say what was completed.
function unexplainedWork(said: Said[], events: JourneyStageActivity[], progress?: Progress): StageTask[] {
  const completed = events
    .filter(event => event.kind === 'completed')
    .map(event => ({ attempt: event.id, role: event.role }))
  if (progress?.events.at(-1) === 'RESULT_RECORDED')
    completed.push({ attempt: progress.attemptId, role: progress.role })
  const names = completed
    .filter(({ attempt }) => !said.some(item => item.attempt === attempt))
    .map(({ role }) => completedWork[role ?? ''] ?? 'Saved the result')
  return [...new Set(names)].map(text => ({ text }))
}

/** One order for every stage and provider: what is starting, what was done and found, then the outcome. */
function stageEntries({
  messages,
  events,
  progress,
  browsedPages,
  tasks = [],
  runningId,
}: {
  messages: JourneyAgentMessage[]
  events: JourneyStageActivity[]
  progress?: Progress
  browsedPages?: number
  tasks?: StageTask[]
  runningId?: string
}): Entry[] {
  const said = spokenMessages(messages, progress)
  const entries: Entry[] = said.map(({ id, text }) => ({ id, text }))
  if (browsedPages)
    entries.splice(1, 0, {
      id: 'browser',
      tasks: [{ text: 'Opened ' + browsedPages + (browsedPages === 1 ? ' page' : ' pages') + ' in the browser' }],
    })
  const unexplained = unexplainedWork(said, events, progress)
  // Finished work sits above the outcome that closes the stage.
  const finished = !runningId && said.length > 1
  if (tasks.length) entries.splice(finished ? -1 : entries.length, 0, { id: 'tasks', tasks })
  else if (unexplained.length) entries.push({ id: 'completed', tasks: unexplained })
  return entries
}

export function StageMessages({
  work,
  children,
  ...stage
}: Parameters<typeof stageEntries>[0] & { work?: Work; children?: ReactNode }) {
  const entries = stageEntries(stage)
  return (
    <div className="min-w-0 space-y-3 text-[13px] leading-5">
      {entries.length > 0 && (
        <ol aria-label="Stage messages" aria-live="polite" aria-relevant="additions" className="space-y-3">
          {entries.map(entry => (
            <li
              key={entry.id}
              className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in"
            >
              {'tasks' in entry ? (
                <StageTasks tasks={entry.tasks} live={Boolean(stage.runningId || work)} />
              ) : (
                entry.text
              )}
            </li>
          ))}
        </ol>
      )}
      <StageMessageContext.Provider value={{ work }}>
        {children || (work && <AgentWorking kind={work[0]}>{work[1]}</AgentWorking>)}
      </StageMessageContext.Provider>
    </div>
  )
}
