// @vitest-environment jsdom

import { webcrypto } from 'node:crypto'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mocks.replace, refresh: mocks.refresh }),
}))
vi.mock('@/actions/conversation/conversation-actions', () => ({ submitConversationMessage: mocks.submit }))
vi.mock('../quality-journeys/[journeyId]/journey-status-observation', () => ({
  useJourneyStatusFreshness: () => ({ newerVersionAvailable: false }),
}))

import { ConversationComposer } from './conversation-composer'

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('accepts keyboard input only once the project chat can handle it', () => {
  const container = document.createElement('div')
  container.innerHTML = renderToString(<ConversationComposer projectId="project-1" />)
  expect(container.querySelector('textarea')).toHaveAttribute('readonly')
  const { getByRole } = render(<ConversationComposer projectId="project-1" />, { container, hydrate: true })
  expect(getByRole('textbox', { name: 'Message the assistant' })).not.toHaveAttribute('readonly')
})

it('announces a held save while keeping the message focused and submitting once', async () => {
  let complete!: (result: { success: true; conversationId: string }) => void
  mocks.submit.mockImplementation(() => new Promise(resolve => (complete = resolve)))
  const user = userEvent.setup()
  render(<ConversationComposer projectId="project-1" />)
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, 'Find checkout cases')
  await user.keyboard('{Enter}')

  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saving message…'))
  expect(message).toHaveFocus()
  expect(message).toHaveAttribute('readonly')
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  await user.keyboard('{Enter}')
  expect(mocks.submit).toHaveBeenCalledOnce()

  await act(async () => complete({ success: true, conversationId: 'conversation-1' }))
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/conversations/conversation-1?project=project-1'))
  expect(mocks.submit).toHaveBeenCalledOnce()
})

it('opens a Journey conversation on the first message and keeps later messages in the Journey', async () => {
  const open = vi.fn().mockResolvedValue({ success: true, conversationId: 'journey-conversation' })
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'journey-conversation' })
  const user = userEvent.setup()
  render(
    <ConversationComposer
      initialContext={{ kind: 'QUALITY_JOURNEY', id: 'journey-1', title: 'Guest checkout' }}
      journey={{ id: 'journey-1', open }}
      projectId="project-1"
    />,
  )

  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, 'Check the guest checkout.')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(open).toHaveBeenCalledOnce()
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: 'journey-conversation',
      content: 'Check the guest checkout.',
      context: { kind: 'QUALITY_JOURNEY', id: 'journey-1', shownTitle: 'Guest checkout' },
    }),
  )
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce())
  expect(mocks.replace).not.toHaveBeenCalled()

  await user.type(message, 'Show the scenarios.')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(2))
  expect(open).toHaveBeenCalledOnce()
})

it('maps an exact suggested answer to the pending Journey question', async () => {
  const open = vi.fn().mockResolvedValue({ success: true, conversationId: 'journey-conversation' })
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'journey-conversation' })
  const question = { journeyId: 'journey-1', revisionId: 'revision-1', questionId: 'question-1', stateHash: 'hash-1' }
  const user = userEvent.setup()
  render(
    <ConversationComposer
      analysisQuestion={question}
      journey={{ id: 'journey-1', open, answerChoices: ['Travel mug', 'Canvas tote'] }}
      projectId="project-1"
    />,
  )
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, 'Use the travel mug')
  await user.keyboard('{Enter}')

  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({ content: 'Answer: Travel mug', analysisQuestion: question }),
  )
})

it('keeps the selected failed step attached to a saved chat message', async () => {
  const user = userEvent.setup()
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'saved-chat' })
  const title = 'Failed step · Confirm order number'
  render(
    <ConversationComposer
      projectId="project-1"
      conversationId="saved-chat"
      initialContext={{ kind: 'REPORT', id: 'report-1', reportStepId: 'step-2', title }}
    />,
  )
  expect(screen.getByText(title)).toBeVisible()
  await user.type(screen.getByRole('textbox', { name: 'Message the assistant' }), 'Explain this failure{Enter}')
  await waitFor(() =>
    expect(mocks.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'saved-chat',
        context: { kind: 'REPORT', id: 'report-1', shownTitle: title, reportStepId: 'step-2' },
      }),
    ),
  )
})
