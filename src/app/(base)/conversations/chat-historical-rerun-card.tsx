import Link from 'next/link'
import { RunCockpit } from '@/components/test-run/run-cockpit'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { withProjectScope } from '@/lib/project-scope'
import { readChatRerunReview } from '@/services/conversation/chat-historical-rerun'
import { readRerunProgress } from '@/services/test-run/historical-rerun-service'
import { ChatRunActivityRefresh } from '../quality-journeys/[journeyId]/chat-run-activity-refresh'
import { HistoricalRerunControl, RerunButton } from '../test-runs/[id]/historical-rerun-control'
import { RefreshRerunStatus } from './refresh-rerun-status'

type Progress = NonNullable<Awaited<ReturnType<typeof readRerunProgress>>>

function progressText({ stage, status, result }: Progress) {
  switch (stage) {
    case 'waiting':
      return 'The rerun is ready. Appraise checks the approved pages again, then runs the test once.'
    case 'checking':
      return 'Checking the approved pages before the test runs.'
    case 'stopped':
      return 'The test did not run, because Appraise could not confirm that the approved pages still match. Open the Journey to review what it found and cancel this rerun.'
    case 'running':
      return 'The rerun is in progress.'
    case 'finished':
      if (result === 'PASSED') return 'The rerun passed.'
      if (result === 'FAILED') return 'The rerun failed.'
      return status === 'CANCELLED' ? 'The rerun was cancelled.' : 'The rerun finished without a verified result.'
  }
}

export async function ChatHistoricalRerunCard({
  projectId,
  testRunId,
  binding,
  conversationId,
  messageId,
  inJourney = false,
}: {
  projectId: string
  testRunId: string
  binding: NonNullable<ConversationRecord['historicalRerun']>
  conversationId: string
  messageId: string
  /** The Journey's own page already shows its current run. */
  inJourney?: boolean
}) {
  const review = await readChatRerunReview(projectId, testRunId, binding)
  if (!review)
    return (
      <p className="mt-2 text-sm text-muted-foreground">
        This saved review is stale. Ask for a fresh review of the original failure.
      </p>
    )
  const chat = { conversationId, messageId }
  if (review.status === 'ready')
    return (
      <div className="mt-2">
        <HistoricalRerunControl
          review={review}
          projectId={projectId}
          testRunId={testRunId}
          artifactView={false}
          chat={chat}
        />
      </div>
    )
  const runId = review.successorRunId
  const progress = runId ? await readRerunProgress({ targetProjectId: projectId, testRunId: runId }) : null
  if (!runId || !progress)
    return (
      <section aria-label="Rerun" className="mt-2 space-y-2 rounded-lg border p-3 text-sm">
        <p>The rerun was recorded. Its run is unavailable.</p>
        <RefreshRerunStatus />
      </section>
    )
  const live = progress.stage === 'checking' || progress.stage === 'running'
  const runHref = withProjectScope(`/test-runs/${encodeURIComponent(runId)}`, projectId)
  const links = [
    { href: runHref, label: 'View rerun' },
    ...(progress.reportId
      ? [
          {
            href: workspaceRecordHref(projectId, { kind: 'REPORT', id: progress.reportId, title: 'Report' }),
            label: 'Open report',
          },
        ]
      : []),
    ...(inJourney
      ? []
      : [
          {
            href: workspaceRecordHref(projectId, { kind: 'QUALITY_JOURNEY', id: progress.journeyId, title: 'Journey' }),
            label: 'Open Journey',
          },
        ]),
  ]
  return (
    <section aria-label="Rerun" className="mt-2 space-y-3 rounded-lg border p-3 text-sm">
      <p role="status" className="font-medium">
        {progressText(progress)}
      </p>
      {progress.stage === 'waiting' && (
        <RerunButton
          request={{
            testRunId,
            projectId,
            reviewHash: binding.reviewHash,
            ...(binding.scenarioRevisionId && { scenarioRevisionId: binding.scenarioRevisionId }),
            chat,
          }}
        />
      )}
      {live && !inJourney && (
        <RunCockpit key={runId} runId={runId} projectId={projectId} logsHref={`${runHref}#test-run-logs`} />
      )}
      <p className="flex flex-wrap gap-x-4 gap-y-1">
        {links.map(link => (
          <Link key={link.label} className="app-focus rounded-sm underline underline-offset-4" href={link.href}>
            {link.label}
          </Link>
        ))}
      </p>
      {/* The page check can return to waiting before the runner takes the queued test. */}
      <ChatRunActivityRefresh active={live || progress.stage === 'waiting'} />
    </section>
  )
}
