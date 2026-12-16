'use client'

import { StatusBadge } from '@/components/ui/status-badge'
import { AnalysisAnswerOptions } from './analysis-answer-options'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

import type { AnalysisRevisionView } from './quality-journey-view-model'

type AnalysisQuestion = AnalysisRevisionView['questions'][number]

type AnalysisQuestionListProps = {
  analysisRevisionId: string
  answers: Record<string, string>
  canAnswer: boolean
  isPending: boolean
  onAnswerChange: (questionId: string, answer: string) => void
  onRecordAnswer: (question: AnalysisQuestion, answer?: string) => void
  questions: AnalysisQuestion[]
  unresolvedQuestionIds: string[]
}

type AnalysisQuestionItemProps = Omit<
  AnalysisQuestionListProps,
  'analysisRevisionId' | 'questions' | 'unresolvedQuestionIds'
> & {
  question: AnalysisQuestion
  unresolved: boolean
  open: boolean
}

function QuestionStatus({ question, unresolved }: Pick<AnalysisQuestionItemProps, 'question' | 'unresolved'>) {
  const answered = question.answers.length > 0
  const status = answered ? 'Answered' : question.required ? 'Open' : 'Open—optional'
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        {question.rationale ? (
          <p className="text-sm text-muted-foreground">Why this matters: {question.rationale}</p>
        ) : null}
      </div>
      <StatusBadge
        tone={unresolved ? 'warning' : answered ? 'success' : 'neutral'}
        label={question.required ? `Required · ${status}` : status}
      />
    </div>
  )
}

function RecordedAnswer({ answer }: { answer: AnalysisQuestion['answers'][number] | undefined }) {
  if (!answer) return null

  return (
    <div className="rounded-xl bg-muted/55 px-3 py-2 text-sm">
      <p className="whitespace-pre-wrap">{answer.answer}</p>
    </div>
  )
}

function AnswerForm({
  answer,
  isPending,
  latest,
  onAnswerChange,
  onRecordAnswer,
  question,
}: Pick<AnalysisQuestionItemProps, 'isPending' | 'onAnswerChange' | 'onRecordAnswer' | 'question'> & {
  answer: string
  latest: AnalysisQuestion['answers'][number] | undefined
}) {
  return (
    <AnalysisAnswerOptions
      key={question.id + (latest?.answerId ?? '')}
      prompt={question.prompt}
      selectionMode={question.selectionMode}
      suggestions={question.suggestedAnswers}
      pending={isPending}
      previous={latest?.answer}
      answer={answer}
      onChange={value => onAnswerChange(question.questionId, value)}
      onSubmit={value => onRecordAnswer(question, value)}
    />
  )
}

function AnalysisQuestionItem({
  answers,
  canAnswer,
  isPending,
  onAnswerChange,
  onRecordAnswer,
  question,
  unresolved,
  open,
}: AnalysisQuestionItemProps) {
  const latest = question.answers.at(-1)
  const answer = answers[question.questionId] ?? ''

  return (
    <li className="rounded-xl border border-border/50 bg-muted/35">
      <details className="p-3" open={open}>
        <summary className="cursor-pointer pr-3 text-sm font-medium">{question.prompt}</summary>
        <div className="mt-3 space-y-3">
          <QuestionStatus question={question} unresolved={unresolved} />
          <RecordedAnswer answer={latest} />
          {question.answers.length > 1 ? (
            <details className="text-sm text-muted-foreground">
              <summary className="cursor-pointer">Earlier answers ({question.answers.length - 1})</summary>
              <ol className="mt-2 space-y-2">
                {question.answers.slice(0, -1).map(answer => (
                  <li className="whitespace-pre-wrap" key={answer.answerId}>
                    {answer.answer}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {canAnswer ? (
            <AnswerForm {...{ answer, isPending, latest, onAnswerChange, onRecordAnswer, question }} />
          ) : null}
        </div>
      </details>
    </li>
  )
}

export function AnalysisQuestionList({
  answers,
  canAnswer,
  isPending,
  onAnswerChange,
  onRecordAnswer,
  questions,
  unresolvedQuestionIds,
}: AnalysisQuestionListProps) {
  const unresolved = new Set(unresolvedQuestionIds)
  const requiredCount = questions.filter(question => question.required).length
  const requiredOpen = questions.filter(question => question.required && !question.answers.length)
  const optionalOpen = questions.filter(question => !question.required && !question.answers.length)
  const answered = questions.filter(question => question.answers.length > 0)

  function questionList(items: AnalysisQuestion[], openFirst = false) {
    return (
      <ol className="space-y-4">
        {items.map((question, index) => (
          <AnalysisQuestionItem
            answers={answers}
            canAnswer={canAnswer}
            isPending={isPending}
            key={question.id}
            onAnswerChange={onAnswerChange}
            onRecordAnswer={onRecordAnswer}
            open={openFirst && index === 0}
            question={question}
            unresolved={unresolved.has(question.questionId)}
          />
        ))}
      </ol>
    )
  }

  return (
    <Card className={requiredOpen.length ? 'journey-chat-surface' : 'border-border/40 bg-muted/20 shadow-none'}>
      <CardHeader className="p-4 pb-2">
        {requiredOpen.length > 0 && (
          <p className="text-xs font-medium text-muted-foreground" aria-live="polite">
            Question {requiredCount - requiredOpen.length + 1} of {requiredCount}
          </p>
        )}
        <CardTitle className="text-base leading-snug">
          <h2 className="app-focus min-w-0 break-words rounded-md" tabIndex={-1}>
            {requiredOpen[0]?.prompt ?? 'Your answers'}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0">
        {requiredOpen.length ? (
          <section
            key={requiredOpen[0]!.id}
            aria-label="Current essential question"
            className="space-y-3 motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1"
          >
            {requiredOpen[0]!.rationale ? (
              <p className="max-w-prose text-sm text-muted-foreground">{requiredOpen[0]!.rationale}</p>
            ) : null}
            {canAnswer ? (
              <AnswerForm
                answer={answers[requiredOpen[0]!.questionId] ?? ''}
                isPending={isPending}
                latest={undefined}
                onAnswerChange={onAnswerChange}
                onRecordAnswer={onRecordAnswer}
                question={requiredOpen[0]!}
              />
            ) : null}
          </section>
        ) : questions.length === 0 ? (
          <p className="text-sm text-muted-foreground">The Analyzer did not raise any questions for this revision.</p>
        ) : (
          <p className="text-sm text-muted-foreground">All essential questions have been answered.</p>
        )}
        {optionalOpen.length ? (
          <details>
            <summary className="cursor-pointer text-sm">Optional questions ({optionalOpen.length})</summary>
            <div className="mt-3">{questionList(optionalOpen)}</div>
          </details>
        ) : null}
        {answered.length ? (
          <details>
            <summary className="cursor-pointer text-sm">Saved answers ({answered.length})</summary>
            <div className="mt-3">{questionList(answered)}</div>
          </details>
        ) : null}
      </CardContent>
    </Card>
  )
}
