// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: vi.fn(),
  answer: vi.fn(),
  approve: vi.fn(),
  requestRevision: vi.fn(),
  freshness: { newerVersionAvailable: false, loadingNewerVersion: false, loadNewerVersion: vi.fn() },
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('../quality-journey-actions', () => ({
  answerQualityJourneyAnalysisQuestionAction: mocks.answer,
  approveQualityJourneyAnalysisAction: mocks.approve,
  requestQualityJourneyAnalysisRevisionAction: mocks.requestRevision,
}))
vi.mock('./journey-status-observation', () => ({ useJourneyStatusFreshness: () => mocks.freshness }))

import { AnalysisReviewControls } from './analysis-review-controls'

const digest = (character: string) => `sha256:${character.repeat(64)}`

const analysis = {
  id: 'analysis-row-1',
  artifactId: 'analysis-charter-1',
  analysisRevisionId: 'analysis-revision-1',
  revision: 1,
  contentHash: digest('a'),
  objectives: ['Checkout'],
  scope: { included: ['Checkout'], excluded: [] },
  requirements: [{ requirementId: 'REQ-PAYMENT', statement: 'Pay by card.', sourceRefs: [] }],
  obligations: [],
  constraints: [],
  assumptions: [],
  risks: [],
  acceptanceSignals: [],
  questions: [
    {
      id: 'question-row-1',
      questionId: 'payment-method',
      prompt: 'Which payment method is in scope?',
      rationale: 'Scenario coverage depends on it.',
      required: true,
      answers: [],
    },
  ],
  publication: { reviewHash: digest('b'), publishedAt: new Date('2026-09-01T00:00:00.000Z') },
  decision: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  mocks.answer.mockResolvedValue({ success: true })
  mocks.approve.mockResolvedValue({ success: true })
  mocks.requestRevision.mockResolvedValue({ success: true })
  mocks.freshness.newerVersionAvailable = false
})

describe('AnalysisReviewControls', () => {
  it('allows an explicit approval beside discussion with expandable current criteria', async () => {
    const user = userEvent.setup()
    render(
      <AnalysisReviewControls
        compact
        analysis={{ ...analysis, questions: [] }}
        analysisReviewHash={digest('b')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />,
    )
    const button = screen.getByRole('button', { name: 'Approve criteria' })
    expect(button).toBeEnabled()
    expect(screen.getByText('Pay by card.')).not.toBeVisible()
    await user.click(screen.getByText(/Review criteria/))
    expect(screen.getByText('Pay by card.')).toBeVisible()
    expect(mocks.approve).not.toHaveBeenCalled()
    await user.click(button)
    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        analysisRevisionId: analysis.analysisRevisionId,
        expectedStateHash: digest('c'),
        contentHash: digest('a'),
      }),
    )
  })

  it('groups mixed criteria once per type and keeps changes tied to the selected item', async () => {
    const user = userEvent.setup()
    function row(id: string, caseType?: string) {
      return {
        obligationId: id,
        requirementId: 'REQ-PAYMENT',
        statement: 'Check ' + id,
        acceptanceSignals: ['Result for ' + id],
        caseType,
      }
    }
    const obligations = [
      row('decline', 'NEGATIVE'),
      row('card', 'CORE'),
      row('legacy'),
      row('expired', 'NEGATIVE'),
      row('receipt', 'CORE'),
    ]
    render(
      <AnalysisReviewControls
        analysis={{ ...analysis, questions: [], obligations }}
        analysisReviewHash={digest('b')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />,
    )
    const review = within(screen.getByRole('region', { name: 'Acceptance criteria review' }))
    expect(review.getAllByRole('heading').map(h => h.textContent)).toEqual(['Core', 'Negative', 'Other'])
    const core = review.getByRole('list', { name: 'Core' })
    expect(core.children).toHaveLength(2)
    expect(core.children[0]).toHaveTextContent('Check card')
    expect(core.children[1]).toHaveTextContent('Result for receipt')
    const negative = review.getByRole('list', { name: 'Negative' })
    expect(negative).toHaveAttribute('start', '3')
    expect(negative.children[1]).toHaveTextContent('Result for expired')
    expect(review.getByRole('list', { name: 'Other' })).toHaveTextContent('Check legacy')
    await user.click(within(negative).getByRole('button', { name: 'Request change: Check expired' }))
    await user.type(review.getByLabelText('Your requested change'), 'Include the error message.')
    await user.click(review.getByRole('button', { name: 'Send change' }))
    expect(mocks.requestRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        feedback: expect.stringContaining('"kind":"obligation","id":"expired","feedback":"Include the error message."'),
      }),
    )
  })

  it.each([false, true])('shows what is excluded without opening anything, compact %s', compact => {
    render(
      <AnalysisReviewControls
        compact={compact}
        analysis={{ ...analysis, questions: [], scope: { included: ['Checkout'], excluded: ['Gift cards'] } }}
        analysisReviewHash={digest('b')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Excluded' })).toBeVisible()
    expect(screen.getByText('Gift cards')).toBeVisible()
  })

  it('offers approval only once the page can act on the click', () => {
    const review = (
      <AnalysisReviewControls
        analysis={{ ...analysis, questions: [] }}
        analysisReviewHash={digest('b')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />
    )
    const serverPage = document.createElement('div')
    serverPage.innerHTML = renderToString(review)
    expect(within(serverPage).getByRole('button', { name: 'Approve criteria' })).toBeDisabled()
    render(review)
    expect(screen.getByRole('button', { name: 'Approve criteria' })).toBeEnabled()
  })

  it('blocks approval for missing Discovery setup while allowing a revision request', async () => {
    render(
      <AnalysisReviewControls
        analysis={{ ...analysis, questions: [] }}
        analysisReviewHash={digest('b')}
        answerable
        discoveryReady={false}
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />,
    )
    expect(screen.getByRole('button', { name: 'Approve criteria' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Approve criteria' }).closest('.journey-chat-surface')).toContainElement(
      screen.getByRole('heading', { name: 'Acceptance criteria' }),
    )
    expect(screen.getByText(/Complete the Discovery setup/)).toBeInTheDocument()
    await userEvent.click(screen.getByText('Details'))
    await userEvent.click(screen.getByRole('button', { name: 'Request change: Pay by card.' }))
    await userEvent.type(screen.getByLabelText('Your requested change'), 'Clarify the test scope.')
    expect(screen.getByRole('button', { name: 'Send change' })).toBeEnabled()
  })

  it('makes unresolved required questions visible and blocks approval', () => {
    render(
      <AnalysisReviewControls
        analysis={analysis}
        analysisReviewHash={digest('c')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={['payment-method']}
      />,
    )

    expect(screen.getByRole('region', { name: 'Current essential question' })).toHaveTextContent('Which payment method')
    expect(screen.queryByRole('button', { name: 'Approve criteria' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Requirements review' })).not.toBeInTheDocument()
  })

  it('reports human acceptance separately from recording and publication', () => {
    render(
      <AnalysisReviewControls
        analysis={{
          ...analysis,
          questions: [],
          decision: { decision: 'APPROVED', reviewHash: digest('b'), createdAt: new Date() },
        }}
        analysisReviewHash={digest('b')}
        answerable={false}
        journeyId="journey-1"
        stage="DISCOVERY"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />,
    )

    expect(screen.getByText('approved decision recorded')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve criteria' })).not.toBeInTheDocument()
  })

  it('records a correction against the latest answer and requests a revision with the current review hash', async () => {
    const user = userEvent.setup()
    const correctedAnalysis = {
      ...analysis,
      questions: [
        {
          ...analysis.questions[0],
          answers: [
            {
              answerId: 'answer-original',
              answer: 'Card payment.',
              contentHash: digest('d'),
              correctionOfAnswerId: null,
              createdAt: new Date('2026-09-01T00:00:00.000Z'),
            },
          ],
        },
      ],
    }
    render(
      <AnalysisReviewControls
        analysis={correctedAnalysis}
        analysisReviewHash={digest('e')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={['payment-method']}
      />,
    )

    await user.click(screen.getByText('Saved answers (1)'))
    await user.type(screen.getByLabelText(/^Correct answer:/), 'Wallet payment.')
    await user.click(screen.getByRole('button', { name: 'Record correction' }))

    expect(mocks.answer).toHaveBeenCalledWith(
      expect.objectContaining({
        journeyId: 'journey-1',
        analysisRevisionId: 'analysis-revision-1',
        questionId: 'payment-method',
        correctionOfAnswerId: 'answer-original',
        answerId: expect.stringMatching(/^analysis-answer:/),
        idempotencyKey: expect.stringMatching(/^analysis-answer-request:/),
      }),
    )
    expect(mocks.refresh).toHaveBeenCalled()

    await user.click(screen.getByText('Details'))
    await user.click(screen.getByRole('button', { name: 'Request change: Pay by card.' }))
    await user.type(screen.getByLabelText('Your requested change'), 'Clarify payment scope.')
    await user.click(screen.getByRole('button', { name: 'Send change' }))

    expect(mocks.requestRevision).toHaveBeenCalledWith(
      expect.objectContaining({ expectedReviewHash: digest('e'), contentHash: digest('a') }),
    )
  })

  it('retains exact retry identity but gives a correction its own identity after refresh', async () => {
    const user = userEvent.setup()
    mocks.answer.mockResolvedValueOnce({ success: false, error: 'Reply lost; retry exact input.' })
    const props = {
      analysisReviewHash: digest('c'),
      answerable: true,
      journeyId: 'journey-1',
      stage: 'ANALYSIS_REVIEW',
      stateHash: digest('c'),
      unresolvedQuestionIds: ['payment-method'],
    }
    const { rerender } = render(<AnalysisReviewControls {...props} analysis={analysis} />)
    await user.type(screen.getByLabelText(/^Your answer:/), 'Card payment.')
    await user.click(screen.getByRole('button', { name: 'Record answer' }))
    const original = mocks.answer.mock.calls[0][0]
    const retry = await screen.findByRole('button', { name: 'Record answer' })
    expect(screen.getByLabelText(/^Your answer:/)).toHaveValue('Card payment.')
    await user.click(retry)
    expect(mocks.answer.mock.calls[1][0]).toEqual(original)
    rerender(
      <AnalysisReviewControls
        {...props}
        analysis={{
          ...analysis,
          questions: [
            {
              ...analysis.questions[0],
              answers: [
                {
                  answerId: original.answerId,
                  answer: 'Card payment.',
                  contentHash: digest('d'),
                  correctionOfAnswerId: null,
                  createdAt: new Date('2026-10-20T00:00:00.000Z'),
                },
              ],
            },
          ],
        }}
      />,
    )
    await user.click(screen.getByText('Saved answers (1)'))
    await user.clear(screen.getByLabelText(/^Correct answer:/))
    await user.type(screen.getByLabelText(/^Correct answer:/), 'Debit card payment.')
    await user.click(screen.getByRole('button', { name: 'Record correction' }))
    const correction = mocks.answer.mock.calls[2][0]
    expect(correction.correctionOfAnswerId).toBe(original.answerId)
    expect(correction.answerId).not.toBe(original.answerId)
    expect(correction.idempotencyKey).not.toBe(original.idempotencyKey)
  })

  it('keeps a published predecessor readable but disables Q&A while waiting for a successor draft', () => {
    render(
      <AnalysisReviewControls
        analysis={analysis}
        analysisReviewHash={digest('c')}
        answerable={false}
        journeyId="journey-1"
        stage="ANALYSIS"
        stateHash={digest('c')}
        unresolvedQuestionIds={['payment-method']}
      />,
    )

    expect(screen.getByText('Which payment method is in scope?')).toBeInTheDocument()
    expect(screen.queryByLabelText(/^Your answer:/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record answer' })).not.toBeInTheDocument()
  })

  it('keeps optional unanswered questions separate from required questions and labels them accurately', () => {
    render(
      <AnalysisReviewControls
        analysis={{
          ...analysis,
          questions: [
            ...analysis.questions,
            {
              id: 'question-row-optional',
              questionId: 'preferred-browser',
              prompt: 'Is there a preferred browser?',
              rationale: 'This can refine compatibility coverage.',
              required: false,
              answers: [],
            },
          ],
        }}
        analysisReviewHash={digest('c')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={['payment-method']}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Which payment method is in scope?' })).toBeInTheDocument()
    expect(screen.getByText('Optional questions (1)')).toBeInTheDocument()
    expect(screen.getByText('Open—optional')).toBeInTheDocument()
  })

  it('keeps editable text local but disables exact analysis actions when a newer state is observed', () => {
    mocks.freshness.newerVersionAvailable = true
    render(
      <AnalysisReviewControls
        analysis={analysis}
        analysisReviewHash={digest('c')}
        answerable
        journeyId="journey-1"
        stage="ANALYSIS_REVIEW"
        stateHash={digest('c')}
        unresolvedQuestionIds={[]}
      />,
    )

    expect(screen.getByText(/Load it before recording answers or a review decision/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/^Your answer:/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve criteria' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
  })
  it('sends targeted criteria feedback and retains drafts across a remount and revision change', async () => {
    const user = userEvent.setup()
    const props = {
      analysisReviewHash: digest('b'),
      answerable: true,
      journeyId: 'journey-1',
      stage: 'ANALYSIS_REVIEW',
      stateHash: digest('c'),
      unresolvedQuestionIds: [],
    }
    const current = {
      ...analysis,
      questions: analysis.questions.map(question => ({ ...question, required: false })),
      requirements: [{ requirementId: 'REQ-PAYMENT', statement: 'Pay by card.', sourceRefs: [] }],
      obligations: [
        {
          obligationId: 'OBL-PAYMENT',
          requirementId: 'REQ-PAYMENT',
          statement: 'Payment confirms the order.',
          acceptanceSignals: ['Confirmation displayed.'],
        },
      ],
    }
    const mounted = render(<AnalysisReviewControls {...props} analysis={current} />)
    expect(screen.queryByLabelText('Your requested change')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument()
    await user.click(screen.getByText('Details'))
    await user.click(screen.getByRole('button', { name: 'Request change: Pay by card.' }))
    await user.type(screen.getByLabelText('Your requested change'), 'Keep this separate draft.')
    await user.click(screen.getByRole('button', { name: 'Request change: Payment confirms the order.' }))
    await user.type(screen.getByLabelText('Your requested change'), 'Show a receipt number.')
    await user.click(screen.getByText('Optional questions (1)'))
    await user.type(screen.getByLabelText(/^Your answer:/), 'USD only.')
    await user.click(screen.getByRole('button', { name: 'Send change' }))
    expect(mocks.requestRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        feedback:
          'Appraise item feedback v1:\n' +
          JSON.stringify({
            general: '',
            items: [{ kind: 'obligation', id: 'OBL-PAYMENT', feedback: 'Show a receipt number.' }],
          }),
      }),
    )
    const originalIdentity = mocks.requestRevision.mock.calls[0][0]
    await user.click(await screen.findByRole('button', { name: 'Send change' }))
    expect(mocks.requestRevision.mock.calls[1][0]).toEqual(originalIdentity)
    await screen.findByRole('button', { name: 'Send change' })
    await user.type(screen.getByLabelText('Your requested change'), ' Include tax.')
    await user.click(screen.getByRole('button', { name: 'Send change' }))
    expect(mocks.requestRevision.mock.calls[2][0].idempotencyKey).not.toBe(originalIdentity.idempotencyKey)
    mounted.unmount()
    const restored = render(<AnalysisReviewControls {...props} analysis={current} />)
    expect(screen.getByLabelText(/^Your answer:/)).toHaveValue('USD only.')
    expect(screen.getByText('Requested change: Show a receipt number. Include tax.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Request change: Payment confirms the order.' }))
    expect(screen.getByLabelText('Your requested change')).toHaveValue('Show a receipt number. Include tax.')
    restored.rerender(
      <AnalysisReviewControls
        {...props}
        analysis={{
          ...current,
          analysisRevisionId: 'analysis-revision-2',
          revision: 2,
          obligations: [{ ...current.obligations[0], acceptanceSignals: ['Receipt number displayed.'] }],
        }}
        previousAnalyses={[current]}
      />,
    )
    expect(screen.getByText('Changed')).toBeInTheDocument()
    expect(screen.getByLabelText('Your requested change')).toHaveValue('')
    expect(screen.getByLabelText(/^Your answer:/)).toHaveValue('')
    expect(screen.getByText('Previous versions and answers (1)')).toBeInTheDocument()
  })
  it('sends directly from the inline editor and preserves its draft after an interrupted response', async () => {
    const user = userEvent.setup()
    mocks.requestRevision.mockRejectedValueOnce(new Error('Connection lost'))
    const props = {
      analysis: { ...analysis, questions: [] },
      journeyId: 'journey-error',
      stage: 'ANALYSIS_REVIEW',
      analysisReviewHash: digest('b'),
      stateHash: digest('c'),
      answerable: true,
      unresolvedQuestionIds: [],
    }
    const mounted = render(<AnalysisReviewControls {...props} />)
    await user.click(screen.getByText('Details'))
    await user.click(screen.getByRole('button', { name: 'Request change: Pay by card.' }))
    expect(screen.getByRole('button', { name: 'Send change' })).toBeDisabled()
    await user.type(screen.getByLabelText('Your requested change'), 'Include declined cards.')
    expect(mocks.requestRevision).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Send change' }))
    expect(mocks.requestRevision).toHaveBeenCalledOnce()
    expect(await screen.findByRole('alert')).toHaveTextContent('The change response was interrupted.')
    expect(screen.getByLabelText('Your requested change')).toHaveValue('Include declined cards.')
    const original = mocks.requestRevision.mock.calls[0][0]
    await user.click(await screen.findByRole('button', { name: 'Send change' }))
    expect(mocks.requestRevision.mock.calls[1][0]).toEqual(original)
    mounted.unmount()
    render(<AnalysisReviewControls {...props} />)
    await user.click(screen.getByText('Details'))
    await user.click(screen.getByRole('button', { name: 'Request change: Pay by card.' }))
    expect(screen.getByLabelText('Your requested change')).toHaveValue('Include declined cards.')
  })

  it('shows one essential question and records a suggested answer through the exact answer action', async () => {
    const user = userEvent.setup()
    render(
      <AnalysisReviewControls
        journeyId="journey-1"
        stateHash={digest('c')}
        analysisReviewHash={digest('b')}
        stage="ANALYSIS"
        answerable
        unresolvedQuestionIds={['payment-method', 'currency']}
        analysis={{
          ...analysis,
          publication: null,
          questions: [
            { ...analysis.questions[0], suggestedAnswers: ['Cards only', 'Cards and wallets'] },
            { ...analysis.questions[0], id: 'question-two', questionId: 'currency', prompt: 'Which currency?' },
          ],
        }}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Which payment method is in scope?' })).toBeVisible()
    expect(screen.queryByText('Which currency?')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cards only, recommended' }))
    expect(screen.queryByLabelText(/^Your answer:/)).not.toBeInTheDocument()
    expect(mocks.answer).toHaveBeenCalledOnce()
    expect(mocks.answer).toHaveBeenCalledWith(
      expect.objectContaining({
        analysisRevisionId: 'analysis-revision-1',
        questionId: 'payment-method',
        answer: 'Cards only',
        answerId: expect.stringMatching(/^analysis-answer:/),
        idempotencyKey: expect.stringMatching(/^analysis-answer-request:/),
      }),
    )
  })
  it('keeps the saved answer visible and moves focus only after the successor is published', async () => {
    const props = {
      journeyId: 'journey-focus',
      stateHash: digest('c'),
      analysisReviewHash: digest('b'),
      answerable: true,
      stage: 'ANALYSIS',
      unresolvedQuestionIds: [],
    }
    const question = { ...analysis.questions[0], suggestedAnswers: ['Cards only', 'Cards and wallets'] }
    const pending = { ...analysis, publication: null, questions: [question] }
    const view = render(
      <AnalysisReviewControls {...props} analysis={pending} unresolvedQuestionIds={[question.questionId]} />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Cards only, recommended' }))
    const answered = {
      ...pending,
      questions: [
        {
          ...question,
          answers: [
            {
              answerId: 'answer-1',
              answer: 'Cards only',
              contentHash: digest('d'),
              correctionOfAnswerId: null,
              createdAt: new Date(),
            },
          ],
        },
      ],
    }
    view.rerender(<AnalysisReviewControls {...props} analysis={answered} />)
    expect(screen.getByText('Saved answers (1)')).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Acceptance criteria' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve criteria' })).not.toBeInTheDocument()
    view.rerender(
      <AnalysisReviewControls
        {...props}
        stage="ANALYSIS_REVIEW"
        previousAnalyses={[answered]}
        analysis={{ ...analysis, analysisRevisionId: 'revision-2', revision: 2, questions: [] }}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Acceptance criteria' })).toHaveFocus()
  })

  it('shows durable feedback beside revised wording in a fresh browser context', () => {
    sessionStorage.clear()
    const previous = {
      ...analysis,
      questions: [],
      criteriaFeedback: { 'requirement:REQ-PAYMENT': 'Include a receipt number.' },
    }
    render(
      <AnalysisReviewControls
        journeyId="journey-fresh"
        stateHash={digest('c')}
        analysisReviewHash={digest('b')}
        stage="ANALYSIS_REVIEW"
        answerable
        unresolvedQuestionIds={[]}
        previousAnalyses={[previous]}
        analysis={{
          ...analysis,
          questions: [],
          revision: 2,
          analysisRevisionId: 'analysis-revision-2',
          requirements: [
            { requirementId: 'REQ-PAYMENT', statement: 'Pay by card and show a receipt number.', sourceRefs: [] },
          ],
        }}
      />,
    )
    expect(screen.getByText('Your previous feedback: Include a receipt number.')).toBeInTheDocument()
    expect(screen.getByText('Pay by card and show a receipt number.')).toBeInTheDocument()
    expect(screen.getByText('Changed')).toBeInTheDocument()
    expect(screen.queryByLabelText('Your requested change')).not.toBeInTheDocument()
    expect(screen.queryByText('Unchanged')).not.toBeInTheDocument()
  })
})

it('keeps a draft and the last published version out of the review while the analyst revises', () => {
  const props = {
    journeyId: 'journey-1',
    stage: 'ANALYSIS',
    answerable: true,
    stateHash: digest('c'),
    analysisReviewHash: digest('b'),
    unresolvedQuestionIds: [],
  }
  const view = render(
    <AnalysisReviewControls {...props} analysis={{ ...analysis, questions: [], publication: null }} />,
  )
  expect(screen.queryByText('Pay by card.')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Approve criteria' })).toBeNull()
  view.rerender(<AnalysisReviewControls {...props} analysis={{ ...analysis, questions: [] }} />)
  expect(screen.queryByText('Pay by card.')).toBeNull()
  view.rerender(<AnalysisReviewControls {...props} stage="ANALYSIS_REVIEW" analysis={{ ...analysis, questions: [] }} />)
  expect(screen.getByText('Pay by card.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Approve criteria' })).toBeEnabled()
})

it('shows a restored custom draft without another click on Other or submitting it', async () => {
  const user = userEvent.setup()
  const question = { ...analysis.questions[0], suggestedAnswers: ['Card', 'Wallet', 'Other'] }
  const review = (
    <AnalysisReviewControls
      journeyId="journey-1"
      stage="ANALYSIS"
      answerable
      stateHash={digest('c')}
      analysisReviewHash={digest('b')}
      unresolvedQuestionIds={['payment-method']}
      analysis={{ ...analysis, publication: null, questions: [question] }}
    />
  )
  const view = render(review)
  await user.click(screen.getByRole('button', { name: 'Other' }))
  await user.type(screen.getByRole('textbox'), 'Bank transfer')
  view.unmount()
  render(review)
  expect(screen.getByRole('textbox')).toHaveValue('Bank transfer')
  const other = screen.getByRole('button', { name: 'Other' })
  expect(other).toHaveAttribute('aria-expanded', 'true')
  await user.click(other)
  expect(screen.queryByRole('textbox')).toBeNull()
  await user.click(other)
  expect(screen.getByRole('textbox')).toHaveValue('Bank transfer')
  expect(mocks.answer).not.toHaveBeenCalled()
})

it('reveals a custom field only on Other and never reuses its text for a new question', async () => {
  const user = userEvent.setup()
  const props = {
    journeyId: 'journey-1',
    stage: 'ANALYSIS',
    answerable: true,
    stateHash: digest('c'),
    analysisReviewHash: digest('b'),
    unresolvedQuestionIds: ['payment-method'],
  }
  const question = { ...analysis.questions[0], suggestedAnswers: ['Card', 'Wallet', 'Other'] }
  const view = render(
    <AnalysisReviewControls {...props} analysis={{ ...analysis, publication: null, questions: [question] }} />,
  )
  expect(screen.queryByRole('textbox')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Other' }))
  expect(mocks.answer).not.toHaveBeenCalled()
  await user.type(screen.getByRole('textbox'), 'Bank transfer')
  await user.click(screen.getByRole('button', { name: 'Record answer' }))
  expect(mocks.answer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ answer: 'Bank transfer' }))
  view.rerender(
    <AnalysisReviewControls
      {...props}
      analysis={{ ...analysis, publication: null, questions: [{ ...question, id: 'two', questionId: 'next' }] }}
    />,
  )
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('keeps multiple choices as a draft, supports Other alongside them and submits exactly one answer', async () => {
  const user = userEvent.setup()
  const question = {
    ...analysis.questions[0],
    selectionMode: 'multiple' as const,
    suggestedAnswers: ['Cards', 'Wallets', 'Bank transfer', 'Other'],
  }
  const content = (
    <AnalysisReviewControls
      journeyId="journey-1"
      stage="ANALYSIS"
      answerable
      stateHash={digest('c')}
      analysisReviewHash={digest('b')}
      unresolvedQuestionIds={['payment-method']}
      analysis={{ ...analysis, publication: null, questions: [question] }}
    />
  )
  const first = render(content)
  const box = (name: string) => screen.getByRole('checkbox', { name })
  const submit = () => screen.getByRole('button', { name: 'Record answer' })
  expect(submit()).toBeDisabled()
  await user.click(box('Wallets'))
  await user.click(box('Cards'))
  await user.click(box('Bank transfer'))
  await user.click(box('Bank transfer'))
  expect(mocks.answer).not.toHaveBeenCalled()
  first.unmount()
  render(content)
  expect(box('Cards')).toBeChecked()
  expect(box('Wallets')).toBeChecked()
  expect(box('Bank transfer')).not.toBeChecked()
  await user.click(box('Other'))
  expect(submit()).toBeDisabled()
  await user.type(screen.getByRole('textbox'), 'Cash')
  expect(screen.getByText('3 selected')).toBeVisible()
  await user.click(submit())
  expect(mocks.answer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ answer: '• Cards\n• Wallets\nOther — Cash', questionId: 'payment-method' }),
  )
})
