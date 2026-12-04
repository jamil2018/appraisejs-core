'use client'

import { StatusBadge } from '@/components/ui/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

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
      <p>{answer.answer}</p>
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
    <div className="space-y-3">
      {question.suggestedAnswers?.length ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label={`Suggested answers for ${question.prompt}`}>
          {question.suggestedAnswers.map((suggestion, index) => (
            <Button
              key={suggestion}
              className="h-auto min-h-9 min-w-0 max-w-full flex-auto whitespace-normal rounded-xl text-left text-sm [overflow-wrap:anywhere] sm:flex-none"
              type="button"
              variant={answer === suggestion ? 'secondary' : 'outline'}
              disabled={isPending || suggestion.trim() === latest?.answer.trim()}
              aria-label={index === 0 ? `${suggestion}, recommended` : suggestion}
              onClick={() => {
                onAnswerChange(question.questionId, suggestion)
                onRecordAnswer(question, suggestion)
              }}
              aria-pressed={answer === suggestion}
            >
              {suggestion}
              {index === 0 ? <span className="text-xs font-normal opacity-70">Recommended</span> : null}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground" htmlFor={`analysis-answer-${question.id}`}>
          {latest ? 'Correct answer' : 'Your answer'}
          <span className="sr-only">: {question.prompt}</span>
        </Label>
        <Textarea
          className="min-h-10 resize-y rounded-xl bg-muted/40"
          id={`analysis-answer-${question.id}`}
          onChange={event => onAnswerChange(question.questionId, event.target.value)}
          placeholder="Or write a different answer"
          rows={1}
          value={answer}
        />
      </div>
      <Button
        className="w-full rounded-xl sm:ml-auto sm:flex sm:w-auto"
        disabled={isPending || !answer.trim() || answer.trim() === latest?.answer.trim()}
        onClick={() => onRecordAnswer(question)}
        type="button"
        variant={latest ? 'outline' : 'default'}
      >
        {isPending ? 'Recording…' : latest ? 'Record correction' : 'Record answer'}
      </Button>
    </div>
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
                  <li key={answer.answerId}>{answer.answer}</li>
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
        <CardTitle className="text-base leading-snug">
          <h2 className="app-focus min-w-0 break-words rounded-md" tabIndex={-1}>
            {requiredOpen[0]?.prompt ?? 'Your answers'}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0">
        {requiredOpen.length ? (
          <section aria-label="Current essential question" className="space-y-3">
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
