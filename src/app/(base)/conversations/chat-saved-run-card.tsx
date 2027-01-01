import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import type { SavedRun } from '@/lib/conversation/saved-test-request'
import { FailureSummary } from '@/components/test-run/failure-summary'
import { StatusBadge } from '@/components/ui/status-badge'
import { readSavedRunOutcome, reviewSavedTests } from '@/services/conversation/saved-test-run'

import { ChatRunActivityRefresh } from '../quality-journeys/[journeyId]/chat-run-activity-refresh'
import { ChatSavedRunButton } from './chat-saved-run-button'

type CardProps = {
  projectId: string
  conversationId: string
  messageId: string
  record: ConversationRecord
  savedRun: SavedRun
}

const states = {
  PASSED: { label: 'Passed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  RUNNING: { label: 'Running', tone: 'info' },
  QUEUED: { label: 'Waiting', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  NO_RESULT: { label: 'No result', tone: 'warning' },
} as const

const card = 'mt-2 min-w-0 space-y-3 rounded-xl border border-border bg-card p-4 text-sm [overflow-wrap:anywhere]'

export async function ChatSavedRunCard({ savedRun, ...props }: CardProps) {
  return savedRun.testRunId ? (
    <StartedRun projectId={props.projectId} testRunId={savedRun.testRunId} />
  ) : (
    <OfferedRun {...props} savedRun={savedRun} />
  )
}

function OfferNotes({ leftOut, changing }: { leftOut: number; changing: number }) {
  return (
    <>
      {leftOut > 0 && (
        <p className="text-muted-foreground">
          {leftOut === 1 ? '1 test is left out' : `${leftOut} tests are left out`} because{' '}
          {leftOut === 1 ? 'it has' : 'they have'} no steps or no suite.
        </p>
      )}
      {changing > 0 && (
        <p>
          {changing === 1 ? 'One test does' : `${changing} tests do`} more than open and read pages, such as clicking or
          typing. Anything {changing === 1 ? 'it changes' : 'they change'} on this site is real, and the run won’t stop
          to ask.
        </p>
      )}
    </>
  )
}

async function OfferedRun({ projectId, conversationId, messageId, record, savedRun }: CardProps) {
  const review = await reviewSavedTests(projectId, record)
  if (!review?.tests.length)
    return <p className="mt-2 text-sm text-muted-foreground">These tests are no longer available to run.</p>
  const { tests, environment, leftOut, hash } = review
  const changing = tests.filter(test => test.mayChangeData).length
  const nativeReview = process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
  const independentTargets = nativeReview && process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS === '1'
  return (
    <section aria-label="Run saved tests" className={card}>
      {savedRun.failure && (
        <p role="alert" className="text-destructive">
          The run didn’t start. {savedRun.failure}
        </p>
      )}
      <p>
        <span className="font-medium">{environment.name}</span>{' '}
        <span className="text-muted-foreground">{environment.baseUrl}</span>
      </p>
      <ul aria-label="Tests to run" className="max-h-60 space-y-1 overflow-y-auto">
        {tests.map(test => (
          <li key={test.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0">{test.title}</span>
            {test.mayChangeData && <StatusBadge label="May change data" tone="warning" />}
          </li>
        ))}
      </ul>
      <OfferNotes leftOut={leftOut} changing={nativeReview ? 0 : changing} />
      {nativeReview && !independentTargets && changing > 0 && (
        <p className="text-muted-foreground">Changing tests are not eligible for this native preview.</p>
      )}
      {(!nativeReview || independentTargets || changing === 0) && (
        <ChatSavedRunButton
          nativeReview={nativeReview}
          label={tests.length === 1 ? 'Run test' : `Run ${tests.length} tests`}
          projectId={projectId}
          conversationId={conversationId}
          messageId={messageId}
          reviewHash={hash}
        />
      )}
    </section>
  )
}

async function StartedRun({ projectId, testRunId }: { projectId: string; testRunId: string }) {
  const run = await readSavedRunOutcome(projectId, testRunId)
  if (!run) return <p className="mt-2 text-sm text-muted-foreground">This run didn’t start or was deleted.</p>
  return (
    <section aria-label="Saved test run" className={card}>
      <p role="status" className="font-medium">
        {run.summary}
      </p>
      <ul aria-label="Test results" className="max-h-96 space-y-2 overflow-y-auto">
        {run.tests.map(test => (
          <li key={test.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0">{test.title}</span>
              <StatusBadge {...states[test.state]} />
            </div>
            {test.failure && <FailureSummary failure={test.failure} />}
          </li>
        ))}
      </ul>
      {run.stopped && <FailureSummary failure={run.stopped} />}
      <ChatRunActivityRefresh active={run.active} intervalMs={2_000} />
    </section>
  )
}
