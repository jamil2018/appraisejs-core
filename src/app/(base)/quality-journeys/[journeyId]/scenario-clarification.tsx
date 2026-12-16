'use client'

import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import type { ScenarioQuestion } from '@/lib/quality-journey/scenario-clarification'
import { checkScenarioPagesAction } from '../quality-journey-actions'
import { AnalysisAnswerOptions } from './analysis-answer-options'
import { StageWorking, useStageQuestion } from './stage-messages'

type Pages = Awaited<ReturnType<typeof checkScenarioPagesAction>>

const reasons: Record<string, string> = {
  PARTIAL: 'I couldn’t check the whole page.',
  SCOPE: 'This draft no longer has a matching approved page for anonymous inspection.',
  ACCESS: 'The page showed sign-in fields, so the read-only check stopped.',
  DOCUMENT: 'The approved page redirected or returned an error.',
  NETWORK: 'The browser couldn’t finish loading the approved page.',
  BLOCKED: 'The page tried to open another location or make a request outside this check.',
  UNSTABLE: 'The page was still changing when the check ended.',
  BROWSER: 'Appraise couldn’t complete the browser check.',
}
const notices: Record<string, string> = {
  data: 'The page couldn’t load some of its data.',
  image: 'Some images didn’t load.',
  font: 'Some fonts didn’t load.',
  media: 'Some media didn’t load.',
  stylesheet: 'Some styles didn’t load.',
  script: 'A page script didn’t load.',
  render: 'The page reported a script error.',
  policy: 'The browser blocked a resource on this page.',
  loading: 'A section was still loading when I checked.',
  frame: 'I couldn’t inspect embedded content.',
  limit: 'This page was too large to inspect in full.',
  unstable: 'The page was still changing when I checked.',
  unavailable: 'I couldn’t check every approved page.',
}
function reviewFindings({ controls, issue, limitations = [] }: Pages, actions: string[]) {
  const field = controls.find(control => control.role === 'searchbox' && control.enabled)
  const button = controls.some(
    control => control.role === 'button' && control.enabled && /^(search|find|go)\b/i.test(control.name),
  )
  const search = actions.some(action => /\bsearch\b/i.test(action))
  const findings =
    issue && issue !== 'PARTIAL'
      ? (reasons[issue] ?? reasons.BROWSER) + ' No interaction was tested.'
      : search
        ? [
            field
              ? field.region === 'header'
                ? 'I found a search field in the header.'
                : 'I found a search field on the page.'
              : 'I couldn’t confirm a search field.',
            button ? 'I also found a search button.' : '',
            'I didn’t submit a search.',
          ]
            .filter(Boolean)
            .join(' ')
        : 'I checked the approved page without typing or clicking.'
  const questions: ScenarioQuestion[] = []
  if (search && !field)
    questions.push({
      prompt: 'Where do you start a search?',
      options: ['In the header', 'In the main part of the page', 'Open the search panel first'],
    })
  if (search && actions.some(action => /\b(run|submit|start|trigger|perform|execute)\b/i.test(action)) && !button)
    questions.push({
      prompt: 'How should the test start the search after typing?',
      options: ['Press Enter', 'Click the search button', 'Wait for results as you type'],
    })
  for (const action of new Set(actions)) {
    if (search && /\b(search|results?)\b/i.test(action)) continue
    const observed = controls.some(
      control => control.enabled && control.name && action.toLowerCase().includes(control.name.toLowerCase()),
    )
    if (!observed)
      questions.push({ prompt: 'What should happen when you take this step? “' + action + '”', options: [] })
  }
  const detail = limitations
    .map(reason => notices[reason])
    .filter(Boolean)
    .join(' ')
  return { findings: issue === 'PARTIAL' ? findings + ' ' + (detail || reasons.PARTIAL) : findings, questions }
}

type Props = {
  journeyId: string
  expectedStateHash: string
  expectedReviewHash: string
  actions: string[]
  questions: ScenarioQuestion[]
  pending: boolean
  onRevise: (answer: string) => void
}

export function ScenarioClarification({
  journeyId,
  expectedStateHash,
  expectedReviewHash,
  actions,
  questions,
  pending,
  onRevise,
}: Props) {
  const [checking, startCheck] = useTransition()
  const [result, setResult] = useState<ReturnType<typeof reviewFindings>>()
  const [answers, setAnswers] = useState<{ prompt: string; text: string }[]>([])
  const [answer, setAnswer] = useState('')
  const needsCheck = actions.length > 0 && !result
  const prompts = new Map(questions.map(question => [question.prompt, question]))
  // A local page check must not overwrite the agent's choice mode.
  for (const question of result?.questions ?? []) {
    if (!prompts.has(question.prompt)) prompts.set(question.prompt, question)
  }
  const remaining = [...prompts.values()].filter(item => !answers.some(answer => answer.prompt === item.prompt))
  const current = needsCheck ? undefined : remaining[0]
  useStageQuestion(!checking && !pending && Boolean(current))
  function check() {
    startCheck(async () => {
      const pages = await checkScenarioPagesAction({ journeyId, expectedStateHash, expectedReviewHash }).catch(() => ({
        controls: [],
        limitations: [],
        issue: 'BROWSER',
      }))
      const updated = reviewFindings(pages, actions)
      if (
        current &&
        !questions.some(q => q.prompt === current.prompt) &&
        !updated.questions.some(q => q.prompt === current.prompt)
      )
        setAnswer('')
      setResult(updated)
    })
  }
  function submit(value?: string) {
    const next =
      current && value
        ? [
            ...answers,
            {
              prompt: current.prompt,
              text: current.prompt + (current.selectionMode === 'multiple' ? '\n' : ' ') + value,
            },
          ]
        : answers
    if (remaining.length > 1) {
      setAnswers(next)
      setAnswer('')
      return
    }
    onRevise(
      [
        'Revise the pending steps with clear expected outcomes. Keep any automation limits separate.',
        result?.findings,
        ...next.map(item => item.text),
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }
  return (
    <section
      aria-label="Resolve scenario questions"
      className="space-y-3 rounded-xl border border-border bg-muted/25 p-4 text-sm"
    >
      {checking ? (
        <StageWorking kind="browser">Checking the approved page</StageWorking>
      ) : pending ? (
        <StageWorking kind="layout">Updating the scenario review</StageWorking>
      ) : null}
      <div aria-live="polite" className="space-y-1">
        {needsCheck ? (
          <>
            <p className="font-medium">Some steps are missing an expected result</p>
            <p className="text-muted-foreground">
              Check the approved page in a read-only browser before answering any questions.
            </p>
          </>
        ) : null}
        {result && (
          <>
            <p className="text-muted-foreground">{result.findings}</p>
            <Button type="button" size="sm" variant="outline" disabled={checking || pending} onClick={check}>
              {checking ? 'Checking the page…' : 'Check again'}
            </Button>
          </>
        )}
        {current && (
          <>
            <p className="text-xs text-muted-foreground">
              Question {answers.length + 1} of {answers.length + remaining.length}
            </p>
            <h3 className="font-medium">{current.prompt}</h3>
          </>
        )}
      </div>
      {needsCheck ? (
        <Button disabled={checking || pending} onClick={check} size="sm">
          {checking ? 'Checking the page…' : 'Check the page'}
        </Button>
      ) : current ? (
        <>
          <AnalysisAnswerOptions
            recommendFirst={false}
            key={current.prompt}
            prompt={current.prompt}
            selectionMode={current.selectionMode}
            suggestions={current.options}
            answer={answer}
            onChange={setAnswer}
            pending={checking || pending}
            onSubmit={submit}
          />
          <p className="text-xs text-muted-foreground">Your last answer requests a revised draft for review.</p>
        </>
      ) : (
        <Button disabled={checking || pending} onClick={() => submit()} size="sm">
          Revise with findings
        </Button>
      )}
    </section>
  )
}
