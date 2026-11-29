// @vitest-environment jsdom

import { webcrypto } from 'node:crypto'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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
