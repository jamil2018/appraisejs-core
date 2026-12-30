'use client'

import { useRouter } from 'next/navigation'
import { z } from 'zod'
import { useEffect, useId, useRef, useState, useTransition, type MutableRefObject } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import { describeUnsupported, type CriteriaCheck } from '@/lib/quality-journey/designer'
import { discoveryTargetUrlSchema } from '@/lib/quality-journey/discovery-target-url'

import {
  answerQualityJourneyAnalysisQuestionAction,
  approveQualityJourneyAnalysisAction,
  requestQualityJourneyAnalysisRevisionAction,
} from '../quality-journey-actions'
import { AnalysisCriteriaReview, formatAnalysisFeedback, type CriteriaFeedback } from './analysis-criteria-review'
import { AnalysisQuestionList } from './analysis-question-list'
import { checkableCriterionRequest, UnsupportedCriteria } from './criteria-check'
import { ExactAnalysisReview } from './exact-analysis-review'
import { useJourneyStatusFreshness } from './journey-status-observation'
import type { AnalysisRevisionView } from './quality-journey-view-model'

const storedDraftSchema = z.object({
  answers: z.record(z.string(), z.string()),
  feedback: z.record(z.string(), z.object({ general: z.string(), criteria: z.record(z.string(), z.string()) })),
})

function actionId(prefix: string) {
  return `${prefix}:${crypto.randomUUID()}`
}

function idsForAction(
  ref: MutableRefObject<Record<string, { answerId: string; idempotencyKey: string }>>,
  key: string,
) {
  if (!ref.current[key]) {
    ref.current[key] = { answerId: actionId('analysis-answer'), idempotencyKey: actionId('analysis-answer-request') }
  }
  return ref.current[key]
}

function reviewAvailability({
  analysisReviewHash,
  answerable,
  hasDecision,
  newerVersionAvailable,
  publication,
  stage,
}: {
  analysisReviewHash: string | undefined
  answerable: boolean
  hasDecision: boolean
  newerVersionAvailable: boolean
  publication: unknown
  stage: string
}) {
  const current = !hasDecision && !newerVersionAvailable
  return {
    canAnswer: answerable && current,
    canReview: stage === 'ANALYSIS_REVIEW' && Boolean(publication) && Boolean(analysisReviewHash) && current,
  }
}

function FreshnessNotice({ newerVersionAvailable }: { newerVersionAvailable: boolean }) {
  if (!newerVersionAvailable) return null
  return (
    <p className="text-sm text-warning" role="status">
      A newer version is available. Load it before recording answers or a review decision.
    </p>
  )
}

type ApprovalControlsProps = Pick<
  React.ComponentProps<typeof ExactAnalysisReview>,
  'analysis' | 'canReview' | 'error' | 'isPending' | 'unresolvedQuestionIds'
> & {
  discoveryReady: boolean
  needsTargetUrl?: boolean
  suggestedTargetUrl?: string
  pages?: string[]
  onApprove: (targetUrl?: string) => void
  criteriaCheck?: CriteriaCheck
  onRequestCheckable: () => void
}

function approvalPageSettings(needsTargetUrl?: boolean, suggestedTargetUrl?: string, pageUrlInput?: string) {
  const showPageUrl = Boolean(needsTargetUrl || suggestedTargetUrl)
  const pageUrl = pageUrlInput ?? suggestedTargetUrl ?? ''
  return {
    showPageUrl,
    pageUrl,
    targetUrl: showPageUrl ? discoveryTargetUrlSchema.safeParse(pageUrl).data : undefined,
  }
}

function ApprovalControls({ criteriaCheck, onRequestCheckable, ...approval }: ApprovalControlsProps) {
  const { analysis, canReview, error, isPending, unresolvedQuestionIds } = approval
  if (!canReview || !criteriaCheck?.unsupported.length) return <PageApproval {...approval} />
  return (
    <>
      <UnsupportedCriteria check={criteriaCheck}>
        <Button type="button" size="sm" disabled={isPending} onClick={onRequestCheckable}>
          {isPending ? 'Sending…' : 'Ask for criteria Appraise can check'}
        </Button>
      </UnsupportedCriteria>
      <ExactAnalysisReview
        analysis={analysis}
        approvalBlockedReason="Change the criteria listed above before approval."
        canReview={canReview}
        error={error}
        isPending={isPending}
        onApprove={() => undefined}
        unresolvedQuestionIds={unresolvedQuestionIds}
      />
    </>
  )
}

function PageApproval({
  discoveryReady,
  needsTargetUrl,
  suggestedTargetUrl,
  pages,
  onApprove,
  ...review
}: Omit<ApprovalControlsProps, 'criteriaCheck' | 'onRequestCheckable'>) {
  const [pageUrlInput, setPageUrlInput] = useState<string>()
  const { showPageUrl, pageUrl, targetUrl } = approvalPageSettings(needsTargetUrl, suggestedTargetUrl, pageUrlInput)
  return (
    <>
      {pages && review.canReview && <ApprovalPages pages={pages} />}
      <ApprovalPageInput
        visible={showPageUrl && review.canReview && !pages}
        needsTargetUrl={needsTargetUrl}
        value={pageUrl}
        onChange={setPageUrlInput}
        disabled={review.isPending}
      />
      <ExactAnalysisReview
        {...review}
        approvalBlockedReason={
          !showPageUrl && !discoveryReady ? 'Complete the Discovery setup before approval.' : undefined
        }
        canReview={review.canReview && (!showPageUrl || Boolean(targetUrl))}
        onApprove={() => onApprove(targetUrl)}
      />
    </>
  )
}

function ApprovalPages({ pages }: { pages: string[] }) {
  const origins = [...new Set(pages.map(page => new URL(page).origin))]
  const site = origins.length === 1 ? origins[0] : ''
  return (
    <section aria-label="Pages to check" className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <h3 className="font-medium">Pages to check</h3>
      <p className="text-muted-foreground">{site ? `${site}, signed out` : 'Opened signed out'}</p>
      <ul className="flex flex-wrap gap-2">
        {pages.map(page => (
          <li key={page} className="rounded-md bg-muted px-2 py-0.5">
            {page.slice(site.length)}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ApprovalPageInput({
  visible,
  needsTargetUrl,
  value,
  onChange,
  disabled,
}: {
  visible: boolean
  needsTargetUrl?: boolean
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const id = useId()
  if (!visible) return null
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {needsTargetUrl ? 'Which page should this Journey check?' : 'Page to check'}
      </label>
      <Input
        id={id}
        type="url"
        placeholder="https://app.example.com/checkout"
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
      />
    </div>
  )
}

export function AnalysisReviewControls({
  compact,
  journeyId,
  stage,
  stateHash,
  analysisReviewHash,
  answerable,
  unresolvedQuestionIds,
  analysis,
  discoveryReady = true,
  needsTargetUrl,
  suggestedTargetUrl,
  pages,
  targetProjectId,
  previousAnalyses = [],
  criteriaCheck,
}: {
  journeyId: string
  stage: string
  stateHash: string
  analysisReviewHash: string | undefined
  answerable: boolean
  unresolvedQuestionIds: string[]
  analysis: AnalysisRevisionView | null
  discoveryReady?: boolean
  needsTargetUrl?: boolean
  suggestedTargetUrl?: string
  pages?: string[]
  targetProjectId?: string
  compact?: boolean
  previousAnalyses?: AnalysisRevisionView[]
  criteriaCheck?: CriteriaCheck
}) {
  const { refresh } = useRouter()
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [feedbackDrafts, setFeedbackDrafts] = useState<Record<string, { general: string; criteria: CriteriaFeedback }>>(
    {},
  )
  const [draftOwner, setDraftOwner] = useState<string | null>(null)
  const revisionKey = analysis?.analysisRevisionId ?? 'pending'
  const criteriaFeedback = feedbackDrafts[revisionKey]?.criteria ?? {}
  function updateFeedback(key: string, value: string) {
    setFeedbackDrafts(current => ({
      ...current,
      [revisionKey]: { general: '', criteria: { ...current[revisionKey]?.criteria, [key]: value } },
    }))
  }
  useEffect(() => {
    try {
      const saved = storedDraftSchema.safeParse(
        JSON.parse(sessionStorage.getItem(`appraise:analysis-drafts:${journeyId}`) ?? 'null'),
      )
      setAnswers(saved.success ? saved.data.answers : {})
      setFeedbackDrafts(saved.success ? saved.data.feedback : {})
    } catch {
      /* Draft persistence is best effort; the server remains authoritative. */
    }
    setDraftOwner(journeyId)
  }, [journeyId])
  useEffect(() => {
    if (draftOwner !== journeyId) return
    try {
      sessionStorage.setItem(
        `appraise:analysis-drafts:${journeyId}`,
        JSON.stringify({ answers, feedback: feedbackDrafts }),
      )
    } catch {
      /* Keep input in memory when browser storage is unavailable. */
    }
  }, [answers, feedbackDrafts, draftOwner, journeyId])
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const ids = useRef<Record<string, { answerId: string; idempotencyKey: string }>>({})
  const reviewIds = useRef<Record<string, { commandId: string; idempotencyKey: string }>>({})
  const revisionIds = useRef<Record<string, { commandId: string; idempotencyKey: string }>>({})
  const freshness = useJourneyStatusFreshness()
  const reviewRef = useRef<HTMLElement>(null)
  const submittedQuestion = useRef<string | null>(null)
  const currentQuestion = analysis?.questions.find(question => question.required && !question.answers.length)

  const reviewReady = stage === 'ANALYSIS_REVIEW' && Boolean(analysis?.publication)
  useEffect(() => {
    if (!submittedQuestion.current || submittedQuestion.current === currentQuestion?.id) return
    // The runner may still be preparing the successor after the final answer.
    // Keep the focus request until a question or published review is available.
    if (!currentQuestion && !reviewReady) return
    submittedQuestion.current = null
    if (document.activeElement === document.body || reviewRef.current?.contains(document.activeElement)) {
      reviewRef.current?.querySelector('h2')?.focus()
    }
  }, [currentQuestion, reviewReady])

  if (!analysis) {
    return (
      <Card className="border-dashed">
        <CardHeader>
          <CardTitle className="text-base">Analysis review</CardTitle>
          <CardDescription>The Requirement Analyzer has not submitted a charter for review yet.</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  const hasDecision = Boolean(analysis.decision)
  const { canAnswer, canReview } = reviewAvailability({
    analysisReviewHash,
    answerable,
    hasDecision,
    newerVersionAvailable: freshness.newerVersionAvailable,
    publication: analysis.publication,
    stage,
  })
  const { analysisRevisionId, artifactId, contentHash } = analysis

  function recordAnswer(question: AnalysisRevisionView['questions'][number], selectedAnswer?: string) {
    if (!canAnswer || isPending) return
    const answer = (selectedAnswer ?? answers[`${analysisRevisionId}:${question.questionId}`])?.trim()
    if (!answer) return
    const latest = question.answers.at(-1)
    if (answer === latest?.answer.trim()) return
    // Exact retries retain identity; a new revision, answer head or edited payload is a new operation.
    const action = idsForAction(
      ids,
      JSON.stringify([analysisRevisionId, question.questionId, latest?.answerId, answer]),
    )
    setError(null)
    if (question.id === currentQuestion?.id) submittedQuestion.current = question.id
    startTransition(async () => {
      const response = await answerQualityJourneyAnalysisQuestionAction({
        journeyId,
        analysisRevisionId,
        questionId: question.questionId,
        answer,
        answerId: action.answerId,
        idempotencyKey: action.idempotencyKey,
        ...(latest ? { correctionOfAnswerId: latest.answerId } : {}),
      }).catch(() => ({
        success: false as const,
        error: 'The connection was interrupted. Retry the same answer to check whether it was saved.',
      }))
      if (!response.success) {
        submittedQuestion.current = null
        const message = response.error ?? 'Unable to record this answer.'
        setError(message)
        toast({ title: 'Answer failed', description: message, variant: 'destructive' })
        return
      }
      setAnswers(current => ({ ...current, [`${analysisRevisionId}:${question.questionId}`]: '' }))
      refresh()
    })
  }

  function requestCheckableCriteria() {
    if (!analysis || !criteriaCheck) return
    const { unsupported } = criteriaCheck
    const other = unsupported
      .filter(item => !item.key)
      .map(item => `${checkableCriterionRequest} ${describeUnsupported(item)}`)
    const items = unsupported.flatMap(({ key, reason }) =>
      key ? [[key, [checkableCriterionRequest, reason].filter(Boolean).join(' ')]] : [],
    )
    sendRevision(formatAnalysisFeedback(analysis, other.join('\n'), Object.fromEntries(items)))
  }

  function requestRevision(criterionKey: string) {
    if (!analysis) return
    sendRevision(formatAnalysisFeedback(analysis, '', { [criterionKey]: criteriaFeedback[criterionKey] ?? '' }))
  }

  function sendRevision(revisionFeedback: string) {
    if (!canReview || isPending) return
    if (!revisionFeedback) return
    const key = JSON.stringify([analysisRevisionId, stateHash, analysisReviewHash, revisionFeedback])
    revisionIds.current[key] ??= {
      commandId: actionId('analysis-revision'),
      idempotencyKey: actionId('analysis-revision-request'),
    }
    const identity = revisionIds.current[key]
    setError(null)
    startTransition(async () => {
      try {
        const response = await requestQualityJourneyAnalysisRevisionAction({
          journeyId,
          analysisRevisionId,
          artifactId,
          contentHash,
          expectedStateHash: stateHash,
          expectedReviewHash: analysisReviewHash,
          feedback: revisionFeedback,
          commandId: identity.commandId,
          idempotencyKey: identity.idempotencyKey,
        })
        if (!response.success) {
          const message = response.error ?? 'Unable to request an analysis revision.'
          setError(message)
          toast({ title: 'Revision request failed', description: message, variant: 'destructive' })
          return
        }
        toast({
          title: 'Revision requested',
          description: 'Your feedback is saved for the next version.',
        })
        refresh()
      } catch {
        setError('The change response was interrupted. Retry to recover the same request.')
      }
    })
  }

  function approve(targetUrl?: string) {
    const key = JSON.stringify([analysisRevisionId, stateHash, targetUrl])
    reviewIds.current[key] ??= {
      commandId: actionId('analysis-review'),
      idempotencyKey: actionId('analysis-review-request'),
    }
    setError(null)
    startTransition(async () => {
      const response = await approveQualityJourneyAnalysisAction({
        journeyId,
        analysisRevisionId,
        artifactId,
        contentHash,
        expectedStateHash: stateHash,
        ...reviewIds.current[key],
        targetProjectId,
        discoveryTargetUrl: targetUrl,
      })
      if (!response.success) {
        const message = response.error ?? 'Unable to approve this analysis revision.'
        setError(message)
        toast({ title: 'Approval failed', description: message, variant: 'destructive' })
        return
      }
      toast({ title: 'Criteria approved' })
      refresh()
    })
  }

  const questionList = (
    <AnalysisQuestionList
      analysisRevisionId={analysisRevisionId}
      answers={Object.fromEntries(
        analysis.questions.map(question => [
          question.questionId,
          answers[`${analysisRevisionId}:${question.questionId}`] ?? '',
        ]),
      )}
      canAnswer={canAnswer}
      isPending={isPending}
      onAnswerChange={(questionId, answer) =>
        setAnswers(current => ({ ...current, [`${analysisRevisionId}:${questionId}`]: answer }))
      }
      onRecordAnswer={recordAnswer}
      questions={analysis.questions}
      unresolvedQuestionIds={unresolvedQuestionIds}
    />
  )
  const previous = previousAnalyses.findLast(previous => previous.publication && previous.revision < analysis.revision)

  if (!analysis.decision && (currentQuestion || stage !== 'ANALYSIS_REVIEW' || !analysis.publication)) {
    return (
      <section ref={reviewRef} className="space-y-4" aria-label="Analysis questions and review controls">
        <FreshnessNotice newerVersionAvailable={freshness.newerVersionAvailable} />
        {analysis.questions.length > 0 && questionList}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </section>
    )
  }

  return (
    <section ref={reviewRef} className="space-y-5" aria-label="Analysis questions and review controls">
      <FreshnessNotice newerVersionAvailable={freshness.newerVersionAvailable} />
      <AnalysisCriteriaReview
        compact={compact}
        analysis={analysis}
        previous={previous}
        previousFeedback={previous?.criteriaFeedback ?? feedbackDrafts[previous?.analysisRevisionId ?? '']?.criteria}
        feedback={criteriaFeedback}
        onFeedbackChange={updateFeedback}
        onSendChange={requestRevision}
        editable={canReview && draftOwner === journeyId}
        isPending={isPending}
        reviewAction={
          <ApprovalControls
            key={journeyId}
            analysis={analysis}
            canReview={canReview}
            discoveryReady={discoveryReady}
            needsTargetUrl={needsTargetUrl}
            suggestedTargetUrl={suggestedTargetUrl}
            pages={pages}
            error={error}
            isPending={isPending}
            onApprove={approve}
            criteriaCheck={criteriaCheck}
            onRequestCheckable={requestCheckableCriteria}
            unresolvedQuestionIds={unresolvedQuestionIds}
          />
        }
      />
      {analysis.questions.length > 0 && questionList}
      {previousAnalyses.length ? (
        <details className="rounded-xl px-1 py-2 text-muted-foreground">
          <summary className="cursor-pointer text-sm font-medium">
            Previous versions and answers ({previousAnalyses.length})
          </summary>
          <div className="mt-4 space-y-5">
            {previousAnalyses.map(previous => (
              <section key={previous.analysisRevisionId} className="space-y-3">
                <h3 className="text-sm font-semibold">Version {previous.revision}</h3>
                {previous.publication && <p className="text-sm">{previous.objectives.join(' · ')}</p>}
                <ul className="space-y-2 text-sm">
                  {previous.publication &&
                    previous.obligations.map(obligation => (
                      <li key={obligation.obligationId}>{obligation.statement}</li>
                    ))}
                </ul>
                {previous.questions.map(question => (
                  <div className="text-sm" key={question.id}>
                    <p className="font-medium">{question.prompt}</p>
                    <p className="whitespace-pre-wrap">{question.answers.at(-1)?.answer ?? 'No answer recorded.'}</p>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  )
}
