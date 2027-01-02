// @vitest-environment jsdom

import { SavedChatActivities } from './chat-activity-log'
import { webcrypto } from 'node:crypto'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useState } from 'react'
import { ComposerDraftProvider, useTransferComposerDraft } from '@/components/navigation/composer-draft'
import { QualityJourneyCreateForm } from '../quality-journeys/quality-journey-create-form'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  prepare: vi.fn(async () => {}),
  submit: vi.fn(),
  recover: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mocks.replace, refresh: mocks.refresh }),
}))
vi.mock('@/actions/conversation/chat-reply-catalog-actions', () => ({
  readChatReplyCatalog: mocks.catalog,
  prepareChatReplySelection: mocks.prepare,
}))
vi.mock('@/actions/conversation/conversation-actions', () => ({
  submitConversationMessage: mocks.submit,
  recoverSavedChat: mocks.recover,
}))
vi.mock('../quality-journeys/[journeyId]/journey-status-observation', () => ({
  useJourneyStatusFreshness: () => ({ newerVersionAvailable: false }),
}))

import * as chatLiveTurn from './chat-live-turn'
import { AnalysisAnswerOptions } from '../quality-journeys/[journeyId]/analysis-answer-options'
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

it('opens commands from the toolbar without inserting text or replacing a draft', async () => {
  const user = userEvent.setup()
  render(<ConversationComposer projectId="project-1" allowProviderReply />)
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  expect(screen.queryByText(/receives this message|Workspace changes and approvals/)).toBeNull()
  const commands = screen.getByRole('button', { name: 'Chat commands' })
  const send = screen.getByRole('button', { name: 'Send message' })
  expect(send).toBeDisabled()
  await user.click(commands)
  expect(message).toHaveValue('')
  expect(commands).toHaveAttribute('aria-expanded', 'true')
  await user.click(screen.getByRole('button', { name: 'Ask agent about /runs' }))
  expect(message).toHaveValue('/runs ')
  expect(commands).toHaveAttribute('aria-expanded', 'false')
  expect(commands).toBeDisabled()
  expect(send).toBeEnabled()
  expect(mocks.submit).not.toHaveBeenCalled()
})

it('keeps the draft when Escape dismisses commands from the message or a suggestion', async () => {
  const user = userEvent.setup()
  render(<ConversationComposer projectId="project-1" allowProviderReply />)
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, '/r')
  expect(screen.getByRole('group', { name: 'Chat commands' })).toBeVisible()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('group', { name: 'Chat commands' })).toBeNull()
  expect(message).toHaveValue('/r')
  await user.keyboard('u')
  screen.getByRole('button', { name: 'Ask agent about /runs' }).focus()
  await user.keyboard('{Escape}')
  expect(message).toHaveFocus()
  expect(message).toHaveValue('/ru')
  expect(screen.queryByRole('group', { name: 'Chat commands' })).toBeNull()
  expect(mocks.submit).not.toHaveBeenCalled()
})

it('suggests slash lookups and lets the user ask the selected agent about one', async () => {
  const user = userEvent.setup()
  render(<ConversationComposer projectId="project-1" allowProviderReply />)
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, '/sc')
  expect(screen.getByRole('button', { name: /\/scenarios Count saved scenarios/ })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Ask agent about /scenarios' }))
  expect(message).toHaveValue('/scenarios ')
  await user.type(message, 'identify missing coverage{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalled())
  expect(mocks.submit.mock.calls[0][0]).toMatchObject({
    content: '/scenarios identify missing coverage',
    replySelection: { provider: 'CHATGPT' },
  })
})

it('keeps the preferred model for follow-ups while submitting a bare lookup locally', async () => {
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'conversation-1' })
  const user = userEvent.setup()
  render(<ConversationComposer projectId="project-1" allowProviderReply />)
  await user.type(screen.getByRole('textbox', { name: 'Message the assistant' }), '/scenarios{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalled())
  expect(mocks.submit.mock.calls[0][0]).toMatchObject({ content: '/scenarios' })
  expect(mocks.submit.mock.calls[0][0].replySelection).toMatchObject({ provider: 'CHATGPT' })
})

it('explains disabled providers without changing the chat selection', async () => {
  mocks.catalog.mockResolvedValue({
    refreshing: false,
    CHATGPT: { state: 'available', models: [{ value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }] },
    CLAUDE_CODE: { state: 'sign_in', models: [] },
    CURSOR: { state: 'unsupported', models: [] },
  })
  const user = userEvent.setup()
  render(<ConversationComposer projectId="project-1" allowProviderReply />)
  await user.click(screen.getByRole('button', { name: /^Model and effort settings: .+/ }))
  await user.click(screen.getByRole('combobox', { name: 'Provider' }))
  const claude = await screen.findByRole('option', { name: 'Claude Code' })
  expect(claude).toHaveAttribute('aria-disabled', 'true')
  await user.hover(claude.parentElement!)
  expect(await screen.findByText('Set up Claude Code in Settings → AI providers to use it.')).toBeVisible()
  expect(screen.getByRole('option', { name: 'ChatGPT' })).toHaveAttribute('aria-selected', 'true')
})

function SwitchingComposer({ configured = false, routed = false }: { configured?: boolean; routed?: boolean }) {
  const [mode, setMode] = useState<'Chat' | 'Journey'>('Chat')
  const transfer = useTransferComposerDraft()
  const next = mode === 'Chat' ? 'Journey' : 'Chat'
  return (
    <>
      <button
        type="button"
        onClick={() => {
          transfer?.('project-1', next)
          setMode(next)
        }}
      >
        Switch to {next}
      </button>
      {mode === 'Chat' ? (
        <ConversationComposer
          projectId="project-1"
          allowProviderReply
          savedModelDefault={configured}
          useJourneyDefaults={configured}
          initialReplySelection={
            configured
              ? {
                  provider: 'CHATGPT',
                  model: 'gpt-6.2-sol',
                  effort: 'low',
                  routing: routed
                    ? { secondaryModel: 'gpt-6.1-sol', autoRoute: true, delegate: false, maxWorkers: 1 }
                    : undefined,
                }
              : undefined
          }
        />
      ) : (
        <QualityJourneyCreateForm
          projectId="project-1"
          environments={[]}
          savedModelDefault={configured}
          defaultSelection={configured ? { provider: 'CLAUDE_CODE', model: 'opus', effort: 'high' } : undefined}
        />
      )}
    </>
  )
}

it('restores routing across Journey and consumes the primary override only on send', async () => {
  mocks.catalog.mockResolvedValue({
    refreshing: false,
    CHATGPT: {
      state: 'available',
      models: [
        { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
        { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      ],
    },
    CLAUDE_CODE: { state: 'unavailable', models: [] },
    CURSOR: { state: 'unavailable', models: [] },
  })
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'conversation-1' })
  const user = userEvent.setup()
  render(
    <StrictMode>
      <ComposerDraftProvider>
        <SwitchingComposer />
      </ComposerDraftProvider>
    </StrictMode>,
  )
  await user.click(screen.getByRole('button', { name: /^Model and effort settings: .+/ }))
  await user.click(screen.getByRole('combobox', { name: 'Effort' }))
  await user.click(await screen.findByRole('option', { name: 'High' }))
  expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent('High')
  expect(screen.getByText('Model routing').closest('details')).not.toHaveAttribute('open')
  await user.click(screen.getByText('Model routing'))
  const secondary = await screen.findByRole('combobox', { name: 'Secondary model' })
  expect(screen.queryByRole('checkbox', { name: 'Automatically route known short tasks' })).toBeNull()
  await user.selectOptions(secondary, 'gpt-6.2-sol')
  await user.click(screen.getByRole('checkbox', { name: 'Automatically route known short tasks' }))
  await user.click(screen.getByRole('checkbox', { name: 'Allow primary model to delegate tasks' }))
  await user.selectOptions(screen.getByRole('combobox', { name: 'Maximum workers' }), '2')
  await user.click(screen.getByRole('checkbox', { name: 'Use primary model for next message' }))
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Switch to Journey' }))
  expect(screen.getByLabelText('What do you want to validate?')).toHaveValue('')
  await user.click(screen.getByRole('button', { name: 'Switch to Chat' }))
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, '/report summarize{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1))
  expect(mocks.submit.mock.calls[0][0].replySelection).toMatchObject({
    provider: 'CHATGPT',
    model: 'gpt-6.1-sol',
    effort: 'high',
    routing: {
      secondaryModel: 'gpt-6.2-sol',
      autoRoute: true,
      delegate: true,
      maxWorkers: 2,
      primaryOnly: true,
    },
  })
  await waitFor(() => expect(message).toHaveValue(''))
  await user.type(message, '/report summarize{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(2))
  expect(mocks.submit.mock.calls[1][0].replySelection.routing).not.toHaveProperty('primaryOnly')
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

it('keeps the ordinary draft through reconnect and sends it with the chosen model using the original key', async () => {
  mocks.submit
    .mockResolvedValueOnce({ success: false, error: 'Connect ChatGPT in Integrations.' })
    .mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
  const user = userEvent.setup()
  render(
    <ConversationComposer
      allowProviderReply
      initialReplySelection={{ provider: 'CHATGPT', model: 'gpt-6.1-sol' }}
      projectId="project-1"
    />,
  )
  expect(screen.getByRole('button', { name: /^Model and effort settings: .+/ })).toHaveTextContent('GPT-6.1 Sol')
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, 'hello')
  await user.keyboard('{Enter}')
  expect(await screen.findByRole('alert')).toHaveTextContent('Connect ChatGPT')
  expect(message).toHaveValue('hello')
  const first = mocks.submit.mock.calls[0][0]
  expect(first).toMatchObject({ content: 'hello', replySelection: { provider: 'CHATGPT', model: 'gpt-6.1-sol' } })
  await user.keyboard('{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(2))
  expect(mocks.submit.mock.calls[1][0].idempotencyKey).toBe(first.idempotencyKey)
})

it.each([
  { provider: 'CHATGPT', model: 'gpt-6.1-sol' },
  { provider: 'CLAUDE_CODE', model: 'sonnet' },
  { provider: 'CURSOR', model: 'default[]' },
] as const)('returns focus to the draft after Stop for $provider so Enter can recover the turn', async selection => {
  const stream = vi.spyOn(chatLiveTurn, 'streamChatSend')
  stream
    .mockImplementationOnce(
      (_project, _input, _onProgress, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true })
        }),
    )
    .mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
  try {
    const user = userEvent.setup()
    render(
      <chatLiveTurn.ChatLiveTurnProvider>
        <chatLiveTurn.ChatLiveTurn />
        <ConversationComposer allowProviderReply initialReplySelection={selection} projectId="project-1" />
      </chatLiveTurn.ChatLiveTurnProvider>,
    )
    const message = screen.getByRole('textbox', { name: 'Message the assistant' })
    await user.type(message, 'Check{Shift>}{Enter}{/Shift}guest checkout')
    expect(message).toHaveValue('Check\nguest checkout')
    expect(stream).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Send message' }))
    const stop = await screen.findByRole('button', { name: 'Stop reply' })
    expect(screen.getByText('You')).toBeVisible()
    const progress = stream.mock.calls[0][2]
    act(() => progress({ kind: 'preparing', stage: 'models' }))
    expect(screen.getByText('Checking selected model…')).toBeVisible()
    act(() => progress({ kind: 'delta', text: 'Partial answer' }))
    expect(screen.getByText('Partial answer')).toBeVisible()
    if (selection.provider === 'CURSOR') {
      expect(screen.getAllByText('Auto')).toHaveLength(2)
      expect(screen.queryByText('default[]')).toBeNull()
    }
    stop.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Reply stopped. Press Enter to recover the same message.',
    )
    expect(message).toHaveValue('Check\nguest checkout')
    expect(screen.queryByText('Partial answer')).not.toBeInTheDocument()
    expect(message).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(stream).toHaveBeenCalledTimes(2))
    expect(stream.mock.calls[1][1]).toEqual(stream.mock.calls[0][1])
  } finally {
    stream.mockRestore()
  }
})

it('restores a saved unanswered Journey question without sending it', async () => {
  const user = userEvent.setup()
  const open = vi.fn()
  const unanswered = 'What if the test post is removed?'
  render(
    <ConversationComposer
      initialContext={{ kind: 'QUALITY_JOURNEY', id: 'journey-1', title: 'Search' }}
      journey={{ id: 'journey-1', open, unanswered }}
      projectId="project-1"
    />,
  )
  await user.click(screen.getByRole('button', { name: 'Use last message' }))
  expect(screen.getByRole('textbox', { name: 'Message the assistant' })).toHaveValue(unanswered)
  expect(open).not.toHaveBeenCalled()
  expect(mocks.submit).not.toHaveBeenCalled()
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
      journeyDiscussion: true,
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

it('streams a Journey question through its provider and keeps the Journey page open', async () => {
  const response = Promise.withResolvers<{ success: true; conversationId: string; messageId: string }>()
  const stream = vi.spyOn(chatLiveTurn, 'streamChatSend').mockReturnValue(response.promise)
  try {
    const user = userEvent.setup()
    render(
      <chatLiveTurn.ChatLiveTurnProvider>
        <chatLiveTurn.ChatLiveTurn />
        <ConversationComposer
          projectId="project-1"
          conversationId="journey-conversation"
          initialContext={{ kind: 'QUALITY_JOURNEY', id: 'journey-1', title: 'Search' }}
          journey={{ id: 'journey-1', open: vi.fn(), provider: 'CURSOR', model: 'default[]' }}
        />
      </chatLiveTurn.ChatLiveTurnProvider>,
    )
    await user.type(
      screen.getByRole('textbox', { name: 'Message the assistant' }),
      'What happens if the post is removed?{Enter}',
    )
    await waitFor(() => expect(stream).toHaveBeenCalledOnce())
    expect(stream.mock.calls[0][1]).toMatchObject({
      conversationId: 'journey-conversation',
      journeyDiscussion: true,
      content: 'What happens if the post is removed?',
    })
    expect(mocks.submit).not.toHaveBeenCalled()
    const report = stream.mock.calls[0][2]
    act(() => report({ kind: 'waiting', conversationId: 'journey-conversation', messageId: 'reply' }))
    expect(screen.getByText('Calling Grok Build…')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Stop reply' })).toBeVisible()
    act(() => report({ kind: 'delta', text: 'Use a visible post at runtime.' }))
    expect(screen.getByText('Use a visible post at runtime.')).toBeVisible()
    await act(async () =>
      response.resolve({ success: true, conversationId: 'journey-conversation', messageId: 'prompt' }),
    )
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalled()
  } finally {
    stream.mockRestore()
  }
})

it('stops and recovers the same saved Journey reply without leaving the Journey', async () => {
  mocks.recover.mockResolvedValue(true)
  const stream = vi.spyOn(chatLiveTurn, 'streamChatSend').mockImplementation((_project, _input, report, signal) => {
    return new Promise((_resolve, reject) => {
      report({ kind: 'waiting', conversationId: 'journey-conversation', messageId: 'saved-reply' })
      signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
    })
  })
  try {
    const user = userEvent.setup()
    render(
      <chatLiveTurn.ChatLiveTurnProvider>
        <chatLiveTurn.ChatLiveTurn />
        <ConversationComposer
          projectId="project-1"
          conversationId="journey-conversation"
          initialContext={{ kind: 'QUALITY_JOURNEY', id: 'journey-1', title: 'Search' }}
          journey={{ id: 'journey-1', open: vi.fn(), provider: 'CURSOR' }}
        />
      </chatLiveTurn.ChatLiveTurnProvider>,
    )
    const message = screen.getByRole('textbox', { name: 'Message the assistant' })
    await user.type(message, 'Explain the current review{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Stop reply' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Reply stopped')
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(mocks.recover).toHaveBeenCalledWith({
        projectId: 'project-1',
        conversationId: 'journey-conversation',
        messageId: 'saved-reply',
      }),
    )
    expect(stream).toHaveBeenCalledOnce()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalled()
  } finally {
    stream.mockRestore()
  }
})

it('sends a clicked suggestion directly to the bound question without replacing chat text', async () => {
  const question = { journeyId: 'journey-1', revisionId: 'revision-1', questionId: 'question-1', stateHash: 'hash-1' }
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'saved-chat' })
  const user = userEvent.setup()
  render(
    <>
      <AnalysisAnswerOptions
        prompt="Who can search?"
        answer=""
        onChange={vi.fn()}
        suggestions={['Visitors', 'Members']}
      />
      <ConversationComposer analysisQuestion={question} conversationId="saved-chat" projectId="project-1" />
    </>,
  )
  const message = screen.getByRole('textbox', { name: 'Message the assistant' })
  await user.type(message, 'Unsaved chat text')
  await user.click(screen.getByRole('button', { name: 'Members' }))
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({ content: 'Answer: Members', analysisQuestion: question }),
  )
  expect(message).toHaveValue('Unsaved chat text')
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

it('labels Grok Build Auto before discovery, then offers the account models and preserves the selected ID', async () => {
  const user = userEvent.setup()
  mocks.catalog.mockResolvedValueOnce({
    refreshing: false,
    CHATGPT: { state: 'available', models: [{ value: 'gpt-7-sol', label: 'GPT-7 Sol' }] },
    CURSOR: {
      state: 'available',
      models: [
        { value: 'default[]', label: 'Auto' },
        { value: 'composer-2', label: 'Composer 2' },
      ],
    },
    CLAUDE_CODE: { state: 'unsupported', models: [] },
  })
  mocks.submit.mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
  render(
    <ConversationComposer
      projectId="project-1"
      allowProviderReply
      initialReplySelection={{ provider: 'CURSOR', model: 'default[]' }}
    />,
  )
  const trigger = screen.getByRole('button', { name: /^Provider and model settings: .+/ })
  expect(trigger).toHaveTextContent('Auto')
  await user.click(trigger)
  await user.click(await screen.findByRole('combobox', { name: 'Model' }))
  // The native secondary select can render its option before the model popup mounts.
  await waitFor(() =>
    expect(
      screen.getAllByRole('option', { name: 'Composer 2' }).some(option => option.hasAttribute('aria-selected')),
    ).toBe(true),
  )
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('combobox', { name: 'Provider' }))
  await user.click(await screen.findByRole('option', { name: 'ChatGPT' }))
  expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('GPT-7 Sol')
  await user.keyboard('{Escape}')
  await user.type(screen.getByRole('textbox', { name: 'Message the assistant' }), 'hello{Enter}')
  await waitFor(() =>
    expect(mocks.submit).toHaveBeenCalledWith(
      expect.objectContaining({ replySelection: { provider: 'CHATGPT', model: 'gpt-7-sol' } }),
    ),
  )
})

it('uses the reserved reply ID on Enter after Stop without a second Send', async () => {
  const user = userEvent.setup()
  mocks.recover.mockResolvedValue(true)
  const stream = vi.spyOn(chatLiveTurn, 'streamChatSend').mockImplementation(
    (_project, _input, progress, signal) =>
      new Promise((_resolve, reject) => {
        progress({ kind: 'waiting', conversationId: 'saved', messageId: 'reply' })
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
  )
  try {
    render(
      <chatLiveTurn.ChatLiveTurnProvider>
        <ConversationComposer
          projectId="one"
          allowProviderReply
          initialReplySelection={{ provider: 'CURSOR', model: 'fixture' }}
        />
      </chatLiveTurn.ChatLiveTurnProvider>,
    )
    await user.type(screen.getByRole('textbox', { name: 'Message the assistant' }), 'Hello fixture{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Stop reply' }))
    await screen.findByRole('alert')
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(mocks.recover).toHaveBeenCalledWith({ projectId: 'one', conversationId: 'saved', messageId: 'reply' }),
    )
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message the assistant' })).toHaveValue(''))
    await user.keyboard('{Enter}')
    expect(stream).toHaveBeenCalledOnce()
    expect(mocks.submit).not.toHaveBeenCalled()
  } finally {
    stream.mockRestore()
  }
})

it('shows provider and verified lookup activity until the response replaces it', async () => {
  const response = Promise.withResolvers<{ success: true; conversationId: string }>()
  const stream = vi.spyOn(chatLiveTurn, 'streamChatSend').mockReturnValue(response.promise)
  try {
    const user = userEvent.setup()
    render(
      <chatLiveTurn.ChatLiveTurnProvider>
        <chatLiveTurn.ChatLiveTurn />
        <ConversationComposer
          allowProviderReply
          initialReplySelection={{ provider: 'CURSOR', model: 'default[]' }}
          projectId="project-1"
        />
      </chatLiveTurn.ChatLiveTurnProvider>,
    )
    await user.type(
      screen.getByRole('textbox', { name: 'Message the assistant' }),
      'How many scenarios are available in this project?{Enter}',
    )
    await waitFor(() => expect(stream).toHaveBeenCalledOnce())
    const report = stream.mock.calls[0][2]
    act(() => report({ kind: 'waiting', conversationId: 'saved', messageId: 'verified-reply' }))
    expect(screen.getByText('Calling Grok Build…')).toBeVisible()
    act(() => report({ kind: 'activity', stage: 'working' }))
    expect(screen.getByText('Looking into test scenarios…')).toBeVisible()
    expect(screen.queryByText('Counting saved test scenarios…')).toBeNull()
    act(() => report({ kind: 'activity', stage: 'query' }))
    expect(
      screen.getByText('Preparing a project query…').closest('[role=status]')?.querySelector('[data-agent-icon=query]'),
    ).not.toBeNull()
    expect(screen.queryByRole('log', { name: 'Completed activities' })).toBeNull()
    act(() => {
      report({ kind: 'completed', stage: 'query' })
      report({ kind: 'activity', stage: 'counting' })
    })
    expect(screen.getByText('Prepared a project query')).toBeVisible()
    expect(screen.queryByText('Counted saved test scenarios')).toBeNull()
    expect(screen.getByText('Counting saved test scenarios…').closest('[role=status]')).toHaveAttribute(
      'aria-atomic',
      'true',
    )
    act(() => report({ kind: 'completed', stage: 'counting' }))
    act(() => report({ kind: 'settled', source: 'appraise', text: 'This project has 12 saved test scenarios.' }))
    expect(screen.queryByText('Counting saved test scenarios…')).toBeNull()
    expect(screen.getByText('This project has 12 saved test scenarios.')).toBeVisible()
    expect(screen.getByText('Counted saved test scenarios')).toBeVisible()
    await act(async () => response.resolve({ success: true, conversationId: 'saved' }))
    const log = render(<SavedChatActivities projectId="other" conversationId="saved" messageId="verified-reply" />)
    expect(screen.queryByText('Counted saved test scenarios')).toBeNull()
    log.rerender(<SavedChatActivities projectId="project-1" conversationId="saved" messageId="verified-reply" />)
    expect(screen.getByText('Counted saved test scenarios')).toBeVisible()
  } finally {
    stream.mockRestore()
  }
})

it('prepares the saved Grok model pair without transmitting a draft', async () => {
  const selection = {
    provider: 'CURSOR' as const,
    model: 'default[]',
    routing: { autoRoute: true, delegate: false, secondaryModel: 'fast', maxWorkers: 1 as const },
  }
  render(<ConversationComposer projectId="project-1" allowProviderReply initialReplySelection={selection} />)
  await waitFor(() => expect(mocks.prepare).toHaveBeenCalledWith('project-1', selection))
  expect(mocks.submit).not.toHaveBeenCalled()
})

it('carries draft text across modes without overwriting distinct untouched provider defaults', async () => {
  const user = userEvent.setup()
  render(
    <ComposerDraftProvider>
      <SwitchingComposer configured />
    </ComposerDraftProvider>,
  )
  const label = /Model and effort settings: GPT-6.2 Sol, Low/i
  expect(screen.getByRole('button', { name: label })).toBeVisible()
  await user.type(screen.getByLabelText('Message the assistant'), 'Check checkout')
  await user.click(screen.getByRole('button', { name: 'Switch to Journey' }))
  expect(screen.getByLabelText('What do you want to validate?')).toHaveValue('Check checkout')
  expect(screen.getByRole('button', { name: /Claude Opus, High/i })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Switch to Chat' }))
  expect(screen.getByLabelText('Message the assistant')).toHaveValue('Check checkout')
  expect(screen.getByRole('button', { name: label })).toBeVisible()
  expect(mocks.submit).not.toHaveBeenCalled()
})

it('blocks an unavailable saved Chat model without preventing a local lookup or choosing another model', async () => {
  const user = userEvent.setup()
  mocks.submit.mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
  render(
    <ConversationComposer
      projectId="project-1"
      allowProviderReply
      savedModelDefault
      initialReplySelection={{ provider: 'CHATGPT', model: 'gpt-6.2-sol', effort: 'high' }}
      initialModels={[{ value: 'gpt-6.1-sol' }]}
    />,
  )
  const message = screen.getByLabelText('Message the assistant')
  expect(screen.getByText(/selected provider or model is unavailable/)).toBeVisible()
  expect(screen.getByRole('button', { name: /Choose a model/ })).toBeVisible()
  await user.type(message, 'hello{Enter}')
  expect(mocks.submit).not.toHaveBeenCalled()
  await user.clear(message)
  await user.type(message, '/runs{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(mocks.submit.mock.calls[0][0]).not.toHaveProperty('replySelection')
})

it('does not warm a Settings-selected Grok model, and removes missing secondary work from the sent snapshot', async () => {
  mocks.submit.mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
  const user = userEvent.setup()
  render(
    <ConversationComposer
      projectId="project-1"
      allowProviderReply
      savedModelDefault
      defaultAutonomy="BALANCED"
      initialReplySelection={{
        provider: 'CURSOR',
        model: 'default[]',
        routing: { autoRoute: true, delegate: true, maxWorkers: 2, secondaryModel: 'gone' },
      }}
      initialModels={[{ value: 'default[]' }]}
    />,
  )
  expect(screen.getByText(/secondary model is unavailable/)).toBeVisible()
  await new Promise(resolve => setTimeout(resolve, 350))
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(mocks.catalog).not.toHaveBeenCalled()
  expect(mocks.submit).not.toHaveBeenCalled()
  await user.type(screen.getByLabelText('Message the assistant'), 'hello{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(mocks.submit.mock.calls[0][0].replySelection).toEqual({
    provider: 'CURSOR',
    model: 'default[]',
    autonomy: 'BALANCED',
  })
})

it('keeps a missing primary blocked after closing a pending catalog refresh', async () => {
  mocks.catalog
    .mockResolvedValueOnce({
      refreshing: true,
      CHATGPT: { state: 'available', models: [] },
      CLAUDE_CODE: { state: 'unavailable', models: [] },
      CURSOR: { state: 'unavailable', models: [] },
    })
    .mockImplementationOnce(() => new Promise(() => {}))
  const user = userEvent.setup()
  render(
    <ConversationComposer
      projectId="project-1"
      allowProviderReply
      savedModelDefault
      initialReplySelection={{ provider: 'CHATGPT', model: 'gpt-6.2-sol' }}
      initialModels={[{ value: 'gpt-6.2-sol' }]}
    />,
  )
  const picker = screen.getByRole('button', { name: /Model and effort settings/ })
  await user.click(picker)
  await screen.findByText(/selected provider or model is unavailable/)
  await user.keyboard('{Escape}')
  await user.click(picker)
  await user.keyboard('{Escape}')
  expect(mocks.catalog).toHaveBeenCalledTimes(2)
  expect(screen.getByText(/selected provider or model is unavailable/)).toBeVisible()
  await user.type(screen.getByLabelText('Message the assistant'), 'hello{Enter}')
  expect(mocks.submit).not.toHaveBeenCalled()
})

it('cannot re-enable missing secondary work by editing effort while discovery is pending', async () => {
  const user = userEvent.setup()
  mocks.submit.mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
  mocks.catalog.mockImplementationOnce(() => new Promise(() => {}))
  render(
    <ConversationComposer
      projectId="project-1"
      allowProviderReply
      savedModelDefault
      initialReplySelection={{
        provider: 'CHATGPT',
        model: 'gpt-6.2-sol',
        routing: { secondaryModel: 'gpt-6.1-sol', delegate: true, autoRoute: true, maxWorkers: 2 },
      }}
      initialModels={[{ value: 'gpt-6.2-sol' }]}
    />,
  )
  await user.click(screen.getByRole('button', { name: /Model and effort settings/ }))
  await user.click(screen.getByRole('combobox', { name: 'Effort' }))
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.keyboard('{Escape}')
  expect(screen.getByText(/secondary model is unavailable/)).toBeVisible()
  await user.type(screen.getByLabelText('Message the assistant'), 'hello{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(mocks.submit.mock.calls[0][0].replySelection).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high' })
  expect(mocks.submit.mock.calls[0][0].replySelection).not.toHaveProperty('routing')
})

it('marks untouched Chat preferences for a Journey but carries an explicit effort override instead', async () => {
  const user = userEvent.setup()
  mocks.submit.mockResolvedValue({ success: true, conversationId: 'conversation-1' })
  mocks.catalog.mockResolvedValueOnce({
    refreshing: false,
    CHATGPT: { state: 'available', models: [{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
    CURSOR: { state: 'unsupported', models: [] },
    CLAUDE_CODE: { state: 'unsupported', models: [] },
  })
  render(
    <ConversationComposer
      projectId="project-1"
      savedModelDefault
      useJourneyDefaults
      allowProviderReply
      initialReplySelection={{ provider: 'CHATGPT', model: 'gpt-6.2-sol', effort: 'low' }}
    />,
  )
  const message = screen.getByLabelText('Message the assistant')
  await user.type(message, 'Test Explore route{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
  expect(mocks.submit.mock.calls[0][0].replySelection.useJourneyDefaults).toBe(true)
  await user.click(screen.getByRole('button', { name: /Model and effort settings/ }))
  await user.click(screen.getByRole('combobox', { name: 'Effort' }))
  await user.click(await screen.findByRole('option', { name: 'High' }))
  await user.keyboard('{Escape}')
  await user.type(message, 'Test checkout{Enter}')
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(2))
  const selection = mocks.submit.mock.calls[1][0].replySelection
  expect(selection.useJourneyDefaults).toBeUndefined()
  expect(selection.effort).toBe('high')
})

it('does not warm an untouched Grok selection on a reopened Chat', async () => {
  vi.useFakeTimers()
  try {
    render(
      <ConversationComposer
        projectId="project-1"
        conversationId="chat"
        allowProviderReply
        initialReplySelection={{ provider: 'CURSOR', model: 'default[]', useJourneyDefaults: true }}
      />,
    )
    await act(() => vi.advanceTimersByTimeAsync(400))
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(mocks.catalog).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it.each(['one-off', 'delegate', 'disable'])(
  'keeps %s routing edits in Chat without changing the Journey model',
  async edit => {
    const user = userEvent.setup()
    mocks.submit.mockResolvedValueOnce({ success: true, conversationId: 'conversation-1' })
    mocks.catalog.mockResolvedValueOnce({
      refreshing: false,
      CHATGPT: {
        state: 'available',
        models: [
          { value: 'gpt-6.2-sol', label: 'Primary' },
          { value: 'gpt-6.1-sol', label: 'Secondary' },
        ],
      },
      CLAUDE_CODE: { state: 'unavailable', models: [] },
      CURSOR: { state: 'unavailable', models: [] },
    })
    render(
      <ComposerDraftProvider>
        <SwitchingComposer configured routed />
      </ComposerDraftProvider>,
    )
    await user.click(screen.getByRole('button', { name: /Model and effort settings/ }))
    await user.click(screen.getByText('Model routing'))
    if (edit === 'disable') await user.selectOptions(screen.getByRole('combobox', { name: 'Secondary model' }), '')
    else
      await user.click(
        await screen.findByRole('checkbox', {
          name: edit === 'delegate' ? 'Allow primary model to delegate tasks' : 'Use primary model for next message',
        }),
      )
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Switch to Journey' }))
    expect(screen.getByRole('button', { name: /Claude Opus, High/i })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Switch to Chat' }))
    await user.type(screen.getByLabelText('Message the assistant'), 'Test Explore route{Enter}')
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce())
    const chosen = mocks.submit.mock.calls[0][0].replySelection
    expect(chosen).toMatchObject({ provider: 'CHATGPT', model: 'gpt-6.2-sol', useJourneyDefaults: true })
    if (edit === 'disable') expect(chosen.routing).toBeUndefined()
    else expect(chosen.routing).toMatchObject(edit === 'delegate' ? { delegate: true } : { primaryOnly: true })
  },
)

it('keeps deliberate model effort editable across modes without sending to an unavailable provider', async () => {
  mocks.catalog
    .mockResolvedValueOnce({
      refreshing: false,
      CHATGPT: { state: 'available', models: [{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
      CLAUDE_CODE: { state: 'install', models: [] },
      CURSOR: { state: 'unsupported', models: [] },
    })
    .mockResolvedValueOnce({
      refreshing: false,
      CHATGPT: { state: 'unsupported', models: [] },
      CLAUDE_CODE: { state: 'install', models: [] },
      CURSOR: { state: 'unsupported', models: [] },
    })
  const user = userEvent.setup()
  render(
    <ComposerDraftProvider>
      <SwitchingComposer configured />
    </ComposerDraftProvider>,
  )
  async function editEffort(name: string) {
    await user.click(screen.getByRole('button', { name: /Model and effort settings/ }))
    await user.click(screen.getByRole('combobox', { name: 'Effort' }))
    await user.click(await screen.findByRole('option', { name }))
    await user.keyboard('{Escape}')
  }
  await editEffort('High')
  await editEffort('Low')
  expect(screen.getByText(/selected provider or model is unavailable/)).toBeVisible()
  await user.type(screen.getByLabelText('Message the assistant'), 'check checkout{Enter}')
  expect(mocks.submit).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Switch to Journey' }))
  expect(screen.getByRole('button', { name: /6.2.*Low/i })).toBeVisible()
})
