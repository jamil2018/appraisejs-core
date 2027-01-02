// @vitest-environment jsdom

import { webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  regressions: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  toast: vi.fn(),
  createDraft: vi.fn(),
  saveDraft: vi.fn(),
  saveStart: vi.fn(),
  restoreDraft: vi.fn(),
  readChoices: vi.fn(),
}))

vi.mock('./regression-actions', () => ({ reviewJourneyRegressions: mocks.regressions }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('./use-journey-provider-choices', () => ({ useJourneyProviderChoices: mocks.readChoices }))
vi.mock('./journey-start-request', () => ({ saveJourneyStart: mocks.saveStart }))
vi.mock('./quality-journey-actions', () => ({
  createQualityJourneyDraftAction: mocks.createDraft,
  saveQualityJourneyDraftAction: mocks.saveDraft,
  restoreQualityJourneyDraftAction: mocks.restoreDraft,
}))

import { QualityJourneyCreateForm as JourneyForm } from './quality-journey-create-form'
import { getBriefFileContext, getBriefRecordContext } from '@/lib/quality-journey/record-context'

async function chooseOption(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  if (!screen.queryByRole('combobox', { name: label })) {
    await user.click(screen.getByRole('button', { name: /Model and effort settings|Provider and model settings/i }))
  }
  await user.click(screen.getByRole('combobox', { name: label }))
  await user.click(await screen.findByRole('option', { name: option }))
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks()
  mocks.regressions.mockResolvedValue({ options: [] })
  mocks.readChoices.mockImplementation(initial => initial)
  mocks.createDraft.mockResolvedValue({
    success: true,
    data: { replayed: false, draft: { id: 'draft-1', version: 1, draftHash: `sha256:${'a'.repeat(64)}` } },
  })
  mocks.saveDraft.mockImplementation(async value => ({
    success: true,
    data: {
      draft: { id: 'draft-1', version: value.expectedVersion + 1, draftHash: `sha256:${'b'.repeat(64)}` },
    },
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const browserScope = { environmentId: 'environment-1', baseUrl: 'http://127.0.0.1:44081/', scopeVersion: 1 }
function QualityJourneyCreateForm(props: Parameters<typeof JourneyForm>[0]) {
  return <JourneyForm environments={[{ id: browserScope.environmentId, name: 'Local', browserScope }]} {...props} />
}
it.each([{ items: [] }, { items: [{ id: 'private', name: 'Protected' }] }])(
  'blocks Start without a public environment %#',
  async ({ items }) => {
    const user = userEvent.setup()
    render(<JourneyForm projectId="project-1" environments={items} />)
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check inventory{Enter}')
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Add environment' })).toHaveAttribute(
      'href',
      '/environments/create?project=project-1',
    )
    expect(mocks.createDraft).not.toHaveBeenCalled()
  },
)

describe('QualityJourneyCreateForm', () => {
  it('only describes the brief when a relative path needs clarification', () => {
    render(<QualityJourneyCreateForm projectId="project-1" projectName="Example project" />)
    const field = screen.getByLabelText('What do you want to validate?')
    expect(field).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByText('History')).toBeNull()
    expect(screen.queryByText('Example project')).toBeNull()
    fireEvent.change(field, { target: { value: 'Check /checkout' } })
    expect(field).toHaveAccessibleDescription(/include its full URL/)
    fireEvent.change(field, { target: { value: 'Check https://example.com/checkout' } })
    expect(field).not.toHaveAttribute('aria-describedby')
  })

  it('starts the editable chat offer with one click and replaces Chat with the Journey view', async () => {
    const prepareAction = vi.fn().mockResolvedValue({ success: true, draftId: 'draft-1' })
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        conversationHref="/conversations/thread"
        defaultSelection={{ provider: 'CURSOR', model: 'default[]' }}
        chatOffer={{ objective: 'Test Blogen search', question: 'Start a Journey?', prepareAction }}
      />,
    )
    expect(prepareAction).not.toHaveBeenCalled()
    const objective = screen.getByLabelText('What do you want to validate?')
    expect(objective).toHaveValue('Test Blogen search')
    fireEvent.change(objective, { target: { value: 'Test Blogen search results' } })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith('/quality-journeys/drafts/draft-1/start?project=project-1'),
    )
    expect(prepareAction).toHaveBeenCalledOnce()
    expect(mocks.createDraft).not.toHaveBeenCalled()
    expect(mocks.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draftId: 'draft-1',
        expectedVersion: 1,
        requirement: { environmentIds: ['environment-1'], objective: 'Test Blogen search results' },
        managedWorkerProvider: 'CURSOR',
        managedWorkerModel: 'default[]',
      }),
      'project-1',
      true,
    )
    expect(screen.getByRole('button', { name: 'Start journey', pressed: true })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Not now', pressed: false })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Open Journey chat' })).toHaveAttribute(
      'href',
      '/quality-journeys/drafts/draft-1/start?project=project-1',
    )
    expect(mocks.saveStart).toHaveBeenCalledOnce()
    expect(mocks.push).not.toHaveBeenCalled()
  })
  it('leaves a stale chat offer unconfirmed', async () => {
    const prepareAction = vi.fn().mockResolvedValue({ success: false, error: 'Offer changed' })
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        conversationHref="/conversations/thread"
        chatOffer={{ objective: 'Test search', question: 'Start a Journey?', prepareAction }}
      />,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start journey' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Offer changed')
    // The form shows the error just before the pending start settles.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start journey' })).toBeEnabled())
    expect(screen.queryByRole('link', { name: 'Open Journey chat' })).toBeNull()
    expect(mocks.saveStart).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
  })
  it('does not declare a saved model unavailable before its catalog loads', () => {
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        draft={{
          id: 'draft-1',
          version: 1,
          draftHash: `sha256:${'a'.repeat(64)}`,
          currentStep: 0,
          requirement: { objective: 'Check checkout.' },
          managedWorkerProvider: 'CODEX',
          managedWorkerModel: 'gpt-6.3-sol',
        }}
        initialProviderChoices={{ readiness: {}, availableModels: {}, refreshing: true }}
      />,
    )
    expect(screen.queryByText(/saved model is unavailable/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Model and effort settings: .+/ })).toHaveTextContent('gpt-6.3-sol')
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeEnabled()
  })

  it('explains the selected environment fallback for a path-only brief', () => {
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        initialProviderChoices={{ readiness: {}, availableModels: {}, refreshing: true }}
      />,
    )
    const objective = screen.getByLabelText('What do you want to validate?')
    fireEvent.change(objective, { target: { value: 'Check the heading on /document.' } })
    expect(screen.getByText(/include its full URL/)).toBeVisible()
    fireEvent.change(objective, { target: { value: 'Check http://127.0.0.1:43827/document and /help.' } })
    expect(screen.queryByText(/include its full URL/)).not.toBeInTheDocument()
  })

  it('keeps the brief and provider selection while background choices arrive', async () => {
    const user = userEvent.setup()
    const initialProviderChoices = { readiness: {}, availableModels: {}, refreshing: true }
    const view = render(
      <QualityJourneyCreateForm projectId="project-1" initialProviderChoices={initialProviderChoices} />,
    )
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check guest checkout.')
    await chooseOption(user, 'Provider', 'Claude Code')
    expect(screen.queryByText(/needs your sign-in/i)).not.toBeInTheDocument()

    mocks.readChoices.mockReturnValue({
      refreshing: false,
      readiness: {
        CLAUDE_CODE: {
          provider: 'CLAUDE_CODE',
          ready: true,
          state: 'ready',
          reason: null,
          actionLabel: null,
          settingsHref: '/settings/agent-setup?provider=CLAUDE_CODE',
        },
      },
      availableModels: { CLAUDE_CODE: [{ value: 'fable', label: 'Claude Fable' }] },
    })
    view.rerender(<QualityJourneyCreateForm projectId="project-1" initialProviderChoices={initialProviderChoices} />)

    expect(screen.getByLabelText('What do you want to validate?')).toHaveValue('Check guest checkout.')
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('Claude Code')
    await chooseOption(user, 'Model', 'Claude Fable')
    expect(screen.getByLabelText('What do you want to validate?')).toHaveValue('Check guest checkout.')
    expect(mocks.createDraft).not.toHaveBeenCalled()
    expect(mocks.saveDraft).not.toHaveBeenCalled()
  })

  it('shows each provider catalog and prevents a saved unavailable model from starting', async () => {
    const user = userEvent.setup()
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        draft={{
          id: 'draft-1',
          version: 1,
          draftHash: `sha256:${'a'.repeat(64)}`,
          currentStep: 0,
          requirement: { objective: 'Check checkout.' },
          managedWorkerProvider: 'CODEX',
          managedWorkerModel: 'gpt-6.1-sol',
        }}
        initialProviderChoices={{
          readiness: {},
          refreshing: false,
          availableModels: {
            CODEX: [{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }],
            CLAUDE_CODE: [{ value: 'fable', label: 'Claude Fable' }],
            CURSOR: [{ value: 'composer-2', label: 'Composer 2' }],
          },
        }}
      />,
    )
    expect(screen.getByText('The saved model is unavailable. Choose another model before starting.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    await chooseOption(user, 'Model', 'GPT-6.2 Sol')
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeEnabled()
    await chooseOption(user, 'Provider', 'Claude Code')
    await chooseOption(user, 'Model', 'Claude Fable')
    await chooseOption(user, 'Provider', 'Grok Build')
    expect(screen.queryByRole('combobox', { name: 'Effort' })).not.toBeInTheDocument()
    await chooseOption(user, 'Model', 'Composer 2')
  })

  it('saves the selected ChatGPT effort with the Journey brief', async () => {
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    await chooseOption(user, 'Effort', 'Medium')
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check checkout.')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() =>
      expect(mocks.createDraft).toHaveBeenCalledWith(
        expect.objectContaining({ managedWorkerProvider: 'CHATGPT', managedWorkerEffort: 'medium' }),
        'project-1',
      ),
    )
  })

  it('saves an explicit Claude Code selection with the brief before starting', async () => {
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    expect(screen.getByRole('button', { name: /^Model and effort settings: .+/ })).toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Model and effort settings: .+/ }))
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('ChatGPT')
    await chooseOption(user, 'Provider', 'Claude Code')
    await chooseOption(user, 'Model', 'Claude Sonnet')
    await chooseOption(user, 'Effort', 'High')
    expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent('High')
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check checkout.')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/drafts/draft-1/start?project=project-1'),
    )
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        managedWorkerProvider: 'CLAUDE_CODE',
        managedWorkerModel: 'sonnet',
        managedWorkerEffort: 'high',
      }),
      'project-1',
    )
    expect(mocks.saveStart).toHaveBeenCalledOnce()
  })

  it('offers one free-text brief and starts without mandatory configuration or a separate review', async () => {
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project one" />)
    expect(screen.getByRole('heading', { level: 1, name: 'What would you like to check?' })).toBeVisible()
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(screen.queryByText(/Sign in to app|Test password/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    await user.type(screen.getByLabelText('What do you want to validate?'), 'A shopper can submit an order.')
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/drafts/draft-1/start?project=project+one'),
    )
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: { environmentIds: ['environment-1'], objective: 'A shopper can submit an order.' },
      }),
      'project one',
    )
    expect(mocks.saveStart).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          draftId: 'draft-1',
          browserGrant: { ...browserScope, recheck: true },
          requirementHash: expect.stringMatching(/^sha256:/),
        }),
      }),
    )
  })

  it('starts a Journey with Enter and preserves Shift+Enter as a new line', async () => {
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" projectName="Demo" />)
    const objective = screen.getByRole('textbox', { name: 'What do you want to validate?' })
    expect(objective).toHaveAttribute('enterkeyhint', 'send')
    await user.type(objective, 'Check checkout{Shift>}{Enter}{/Shift}then pay')
    expect(objective).toHaveValue('Check checkout\nthen pay')
    expect(mocks.createDraft).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/drafts/draft-1/start?project=project-1'),
    )
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: { environmentIds: ['environment-1'], objective: 'Check checkout\nthen pay' },
      }),
      'project-1',
    )
    expect(mocks.saveStart).toHaveBeenCalledTimes(1)
  })

  it('keeps a draft editable while the selected provider needs setup', async () => {
    const user = userEvent.setup()
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        preferredProvider="CLAUDE_CODE"
        initialProviderChoices={{
          refreshing: false,
          availableModels: {},
          readiness: {
            CODEX: {
              provider: 'CODEX',
              ready: true,
              state: 'ready',
              reason: null,
              actionLabel: null,
              settingsHref: '/settings/agent-setup?provider=CODEX',
            },
            CLAUDE_CODE: {
              provider: 'CLAUDE_CODE',
              ready: false,
              state: 'sign_in',
              reason: 'Claude Code needs your sign-in.',
              actionLabel: 'Sign in to Claude Code',
              settingsHref: '/settings/agent-setup?provider=CLAUDE_CODE',
            },
            CURSOR: {
              provider: 'CURSOR',
              ready: false,
              state: 'sign_in',
              reason: 'Grok Build needs your sign-in.',
              actionLabel: 'Sign in to Grok Build',
              settingsHref: '/settings/agent-setup?provider=CURSOR',
            },
          },
        }}
      />,
    )
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check checkout.')
    await user.click(screen.getByRole('button', { name: /^Model and effort settings: .+/ }))
    await user.click(screen.getByRole('combobox', { name: 'Provider' }))
    const grok = await screen.findByRole('option', { name: 'Grok Build' })
    expect(grok).toHaveAttribute('aria-disabled', 'true')
    await user.hover(grok.parentElement!)
    expect(await screen.findByText('Set up Grok Build in Settings → AI providers to use it.')).toBeVisible()
    await user.keyboard('{Escape}{Escape}')
    expect(screen.getByText('Claude Code needs your sign-in.')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Sign in to Claude Code' })).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link', { name: 'Sign in to Claude Code' })).toHaveAttribute(
      'href',
      '/settings/agent-setup?provider=CLAUDE_CODE',
    )
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    await user.click(screen.getByRole('textbox', { name: 'What do you want to validate?' }))
    await user.keyboard('{Enter}')
    expect(mocks.createDraft).not.toHaveBeenCalled()
    expect(mocks.saveStart).not.toHaveBeenCalled()
  })

  it('clears a saved model and effort when the user selects provider defaults', async () => {
    const user = userEvent.setup()
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        draft={{
          id: 'draft-1',
          version: 2,
          draftHash: `sha256:${'a'.repeat(64)}`,
          currentStep: 0,
          requirement: { objective: 'Check checkout.' },
          managedWorkerProvider: 'CLAUDE_CODE',
          managedWorkerModel: 'sonnet',
          managedWorkerEffort: 'high',
        }}
      />,
    )
    await chooseOption(user, 'Model', 'Provider default')
    await chooseOption(user, 'Effort', 'Default')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalled())
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ managedWorkerModel: null, managedWorkerEffort: null }),
      'project-1',
      true,
    )
  })

  it('does not write unsubmitted edits in chat or Journey', async () => {
    const user = userEvent.setup()
    for (const conversationHref of [undefined, '/conversations/chat']) {
      const view = render(<QualityJourneyCreateForm projectId="project-1" conversationHref={conversationHref} />)
      await user.type(screen.getByLabelText('What do you want to validate?'), 'An unfinished idea')
      view.unmount()
    }
    expect(mocks.createDraft).not.toHaveBeenCalled()
    expect(mocks.saveDraft).not.toHaveBeenCalled()
    expect(mocks.saveStart).not.toHaveBeenCalled()
  })

  it('retains a verified record reference in the exact saved brief', async () => {
    const reference = {
      source: 'appraise.record/v1' as const,
      kind: 'test-case' as const,
      id: 'checkout-case',
      title: 'Guest checkout shows an order number',
    }
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" recordContext={reference} />)
    expect(screen.getByText(reference.title)).toBeVisible()
    expect(mocks.createDraft).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('What do you want to validate?'), 'Verify the confirmation page.')
    expect(mocks.createDraft).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledOnce())
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: {
          environmentIds: ['environment-1'],
          objective: 'Verify the confirmation page.',
          context: JSON.stringify(reference),
        },
      }),
      'project-1',
    )
    expect(mocks.saveStart).toHaveBeenCalledOnce()
  })

  it('saves a selected text file with the record context and restores its chip from a draft', async () => {
    const reference = {
      source: 'appraise.record/v1' as const,
      kind: 'test-case' as const,
      id: 'checkout-case',
      title: 'Guest checkout',
    }
    const user = userEvent.setup()
    const view = render(<QualityJourneyCreateForm projectId="project-1" recordContext={reference} />)
    await user.upload(
      screen.getByLabelText('Text file'),
      new File(['Guest checkout title must appear.'], 'notes.md', { type: 'text/markdown' }),
    )
    expect(await screen.findByText('notes.md')).toBeVisible()
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check the checkout title.')
    expect(mocks.createDraft).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledOnce())
    const saved = mocks.createDraft.mock.calls[0][0].requirement
    expect(getBriefFileContext(saved.context)?.file).toEqual({
      name: 'notes.md',
      content: 'Guest checkout title must appear.',
    })
    expect(getBriefRecordContext(saved.context)).toEqual(reference)

    view.unmount()
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        draft={{ id: 'draft-1', version: 2, draftHash: `sha256:${'a'.repeat(64)}`, currentStep: 0, requirement: saved }}
      />,
    )
    expect(screen.getByText('notes.md')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Remove file' }))
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalled())
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requirement: {
          environmentIds: ['environment-1'],
          objective: 'Check the checkout title.',
          context: JSON.stringify(reference),
        },
      }),
      'project-1',
      true,
    )
  })

  it('rejects an oversized attachment before it enters a saved brief', async () => {
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    await user.upload(screen.getByLabelText('Text file'), new File(['a'.repeat(6_001)], 'large.txt'))
    expect(await screen.findByRole('alert')).toHaveTextContent('up to 6 KB')
    expect(screen.queryByText('large.txt')).not.toBeInTheDocument()
    expect(mocks.createDraft).not.toHaveBeenCalled()
  })

  it('preserves all existing structured intent while editing the brief', async () => {
    const user = userEvent.setup()
    const requirement = {
      objective: 'Existing goal',
      context: 'Business context',
      coverageRigor: 'COMPREHENSIVE' as const,
      testDimensions: ['API' as const],
      includedScope: ['Checkout'],
      environmentIds: ['environment-1'],
      desiredEvidenceSignals: ['Order ID'],
      excludedScope: ['Refunds'],
      risks: ['Double submission'],
    }
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        draft={{ id: 'draft-1', version: 4, draftHash: `sha256:${'a'.repeat(64)}`, currentStep: 3, requirement }}
      />,
    )
    await user.clear(screen.getByLabelText('What do you want to validate?'))
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Updated goal')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalled())
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requirement: { ...requirement, objective: 'Updated goal' },
      }),
      'project-1',
      true,
    )
  })

  it('shows a save error and preserves the brief for retry', async () => {
    mocks.createDraft.mockResolvedValue({ success: false, error: 'The active project no longer exists.' })
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Checkout')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The active project no longer exists.')
    expect(screen.getByLabelText('What do you want to validate?')).toHaveValue('Checkout')
    expect(mocks.push).not.toHaveBeenCalled()
  })

  it('offers archived drafts a restore path', async () => {
    mocks.restoreDraft
      .mockResolvedValueOnce({ success: false, error: 'The draft has changed. Reload it.' })
      .mockResolvedValue({ success: true, data: { draft: { id: 'draft-1' } } })
    const user = userEvent.setup()
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
        draft={{
          id: 'draft-1',
          status: 'ARCHIVED',
          version: 3,
          draftHash: `sha256:${'a'.repeat(64)}`,
          currentStep: 1,
          requirement: { objective: 'Archived brief' },
        }}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Restore draft' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The draft has changed. Reload it.')
    await user.click(screen.getByRole('button', { name: 'Restore draft' }))
    expect(mocks.restoreDraft).toHaveBeenCalledWith({ draftId: 'draft-1', expectedVersion: 3 }, 'project-1')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

it('requires an explicit environment when multiple choices exist', async () => {
  const environments = [
    { id: 'one', name: 'Local' },
    { id: 'two', name: 'Staging' },
  ].map(env => ({ ...env, browserScope: { ...browserScope, environmentId: env.id } }))
  const user = userEvent.setup()
  render(<QualityJourneyCreateForm projectId="project-1" environments={environments} />)
  await user.type(screen.getByLabelText('What do you want to validate?'), 'Check inventory')
  const start = screen.getByRole('button', { name: 'Start journey' })
  expect(start).toBeDisabled()
  await user.click(screen.getByRole('radio', { name: 'Staging' }))
  expect(screen.queryByRole('checkbox')).toBeNull()
  await user.click(start)
  await waitFor(() =>
    expect(mocks.saveStart).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ browserGrant: { ...environments[1]!.browserScope, recheck: true } }),
      }),
    ),
  )
  await waitFor(() =>
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: { objective: 'Check inventory', environmentIds: [environments[1]!.id] },
      }),
      'project-1',
    ),
  )
})

const extra = {
  caseId: 'coupon',
  module: 'Checkout',
  title: 'Apply coupon',
  commit: 'a'.repeat(40),
  path: 'base.ts',
  from: ['search.ts', 'base.ts'],
  to: ['checkout.ts', 'base.ts'],
  scope: 'Regression [regression.' + 'a'.repeat(24) + '] ["Checkout","Apply coupon"]',
}
it.each(['CHATGPT', 'CLAUDE_CODE', 'CURSOR'] as const)(
  'requires a regression decision and saves only selected checks for %s',
  async provider => {
    mocks.regressions.mockResolvedValue({
      options: [extra, { ...extra, title: 'Pay by card', caseId: 'pay', scope: 'not selected' }],
    })
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" preferredProvider={provider} />)
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Test Search{Enter}')
    const box = await screen.findByRole('checkbox', { name: /Apply coupon/ })
    expect(box).not.toBeChecked()
    expect(mocks.createDraft).not.toHaveBeenCalled()
    await user.click(box)
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Include selected (1)' }))
    expect(mocks.saveStart).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.saveStart).toHaveBeenCalledTimes(1))
    expect(mocks.createDraft.mock.calls[0][0]).toMatchObject({
      managedWorkerProvider: provider,
      requirement: { objective: 'Test Search', includedScope: [extra.scope] },
    })
  },
)
it('checks automatically while drafting and keeps extra tests out when declined', async () => {
  mocks.regressions.mockResolvedValue({ options: [extra] })
  const user = userEvent.setup()
  render(<QualityJourneyCreateForm projectId="project-1" />)
  await user.type(screen.getByLabelText('What do you want to validate?'), 'Search')
  expect(screen.queryByText(/Checking shared dependencies/)).toBeNull()
  await user.click(await screen.findByRole('button', { name: 'Keep original scope' }))
  await user.click(screen.getByRole('button', { name: 'Start journey' }))
  await waitFor(() => expect(mocks.saveStart).toHaveBeenCalledTimes(1))
  expect(mocks.createDraft.mock.calls[0][0].requirement.includedScope).toBeUndefined()
})

it('requires a fresh decision after editing and restoring the objective', async () => {
  mocks.regressions.mockResolvedValue({ options: [extra] })
  const user = userEvent.setup()
  render(<QualityJourneyCreateForm projectId="project-1" />)
  const objective = screen.getByLabelText('What do you want to validate?')
  await user.type(objective, 'Search{Enter}')
  await user.click(await screen.findByRole('checkbox', { name: /Apply coupon/ }))
  await user.click(screen.getByRole('button', { name: 'Include selected (1)' }))
  await user.type(objective, 'x{Backspace}{Enter}')
  expect(await screen.findByRole('checkbox', { name: /Apply coupon/ })).not.toBeChecked()
  expect(mocks.createDraft).not.toHaveBeenCalled()
})

it('clears a missing Settings model and snapshots the replacement with the reviewed autonomy', async () => {
  const user = userEvent.setup()
  render(
    <QualityJourneyCreateForm
      projectId="project-1"
      savedModelDefault
      defaultSelection={{ provider: 'CHATGPT', model: 'gpt-5-sol', effort: 'high' }}
      defaultAutonomy="BALANCED"
      initialProviderChoices={{
        readiness: {},
        refreshing: false,
        availableModels: { CHATGPT: [{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
      }}
    />,
  )
  const brief = screen.getByLabelText('What do you want to validate?')
  await user.type(brief, 'Check checkout{Enter}')
  expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
  expect(mocks.createDraft).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: /Choose a model/ })).toBeVisible()
  await chooseOption(user, 'Model', 'GPT-6.2 Sol')
  expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent('Default')
  await chooseOption(user, 'Effort', 'Low')
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Start journey' }))
  await waitFor(() => expect(mocks.saveStart).toHaveBeenCalledOnce())
  expect(mocks.createDraft.mock.calls[0][0]).toMatchObject({
    managedWorkerProvider: 'CHATGPT',
    managedWorkerModel: 'gpt-6.2-sol',
    managedWorkerEffort: 'low',
  })
  expect(mocks.saveStart.mock.calls[0][0].input).toMatchObject({ autonomy: 'BALANCED' })
})

it('allows a suggested Chat environment to be changed before Start and keeps reviewed revisions scoped', async () => {
  const environments = [
    { id: 'local', name: 'Local' },
    { id: 'staging', name: 'Staging' },
  ].map(env => ({ ...env, browserScope: { ...browserScope, environmentId: env.id } }))
  const draft = {
    id: 'draft-1',
    currentStep: 0,
    version: 1,
    draftHash: 'sha256:' + 'a'.repeat(64),
    requirement: { objective: 'Test Explore route', environmentIds: ['staging'] },
  }
  const props = { projectId: 'project-1', conversationHref: '/conversations/chat', environments }
  const user = userEvent.setup()
  const view = render(<QualityJourneyCreateForm {...props} draft={draft} defaultAutonomy="FULL" />)
  expect(screen.getByRole('radio', { name: 'Staging' })).toBeChecked()
  await user.click(screen.getByRole('radio', { name: 'Local' }))
  expect(mocks.saveDraft).not.toHaveBeenCalled()
  expect(mocks.saveStart).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Start journey' }))
  await waitFor(() => expect(mocks.saveStart).toHaveBeenCalledOnce())
  expect(mocks.saveDraft.mock.calls[0][0].requirement.environmentIds).toEqual(['local'])
  expect(mocks.saveStart.mock.calls[0][0].input).toMatchObject({
    browserGrant: { environmentId: 'local', recheck: true },
    autonomy: 'FULL',
  })
  view.unmount()
  render(<QualityJourneyCreateForm {...props} draft={{ ...draft, version: 2 }} />)
  expect(screen.queryByRole('radio', { name: 'Local' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Start journey' }))
  await waitFor(() => expect(mocks.saveStart).toHaveBeenCalledTimes(2))
  expect(mocks.saveStart.mock.calls[1][0].input.browserGrant.environmentId).toBe('staging')
})
