import { Suspense } from 'react'
import { readCoverageReview } from '@/services/reconciliation/coverage-review'
import { coverageRequest, showCoverageReply, historyIntro } from '@/services/reconciliation/feature-knowledge'
import { CoverageReview } from './coverage-review'

type Props = { projectId: string; journeyId?: string; stage?: string; reply?: string; question?: string }
export function ProjectCoverage(props: Props) {
  const requested = showCoverageReply(props.reply ?? '')
  if (
    !requested &&
    (!props.journeyId || !['AUTOMATION', 'EXECUTION', 'TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(props.stage ?? ''))
  )
    return null
  const prefix = historyIntro + ' Feature — '
  const selected = props.reply?.startsWith(prefix) ? props.reply.slice(prefix.length).trim() : undefined
  const request = coverageRequest(props.question ?? '')
  return (
    <Suspense
      fallback={
        <p role="status" className="text-sm text-muted-foreground">
          Comparing saved coverage…
        </p>
      }
    >
      <Results
        projectId={props.projectId}
        journeyId={requested ? undefined : props.journeyId}
        feature={request?.kind === 'review' ? request.feature : selected}
      />
    </Suspense>
  )
}
async function Results({ projectId, journeyId, feature }: Props & { feature?: string }) {
  const review = await readCoverageReview(projectId, { journeyId, feature }).catch(() => null)
  if (!review) return <p role="alert">Coverage comparison unavailable. No tests were changed.</p>
  if (journeyId && !review.pairs.length && !review.history?.some(row => row.changes.length)) return null
  return <CoverageReview projectId={projectId} review={review} />
}
