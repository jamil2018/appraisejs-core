// @vitest-environment jsdom

import { webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  toast: vi.fn(),
  createDraft: vi.fn(),
  saveDraft: vi.fn(),
  confirmDraft: vi.fn(),
  restoreDraft: vi.fn(),
  ensureEnvironment: vi.fn(),
  readChoices: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('./use-journey-provider-choices', () => ({ useJourneyProviderChoices: mocks.readChoices }))
vi.mock('./quality-journey-actions', () => ({
  createQualityJourneyDraftAction: mocks.createDraft,
  saveQualityJourneyDraftAction: mocks.saveDraft,
  confirmQualityJourneyDraftAction: mocks.confirmDraft,
  restoreQualityJourneyDraftAction: mocks.restoreDraft,
  ensureQualityJourneyIntakeEnvironmentAction: mocks.ensureEnvironment,
}))

import { QualityJourneyCreateForm } from './quality-journey-create-form'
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

describe('QualityJourneyCreateForm', () => {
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
    expect(screen.getByRole('button', { name: 'Model and effort settings' })).toHaveTextContent('gpt-6.3-sol')
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeEnabled()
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
    await chooseOption(user, 'Provider', 'Cursor')
    expect(screen.queryByRole('slider', { name: 'Effort' })).not.toBeInTheDocument()
    await chooseOption(user, 'Model', 'Composer 2')
  })

  it('saves an explicit Claude Code selection with the brief before confirmation', async () => {
    mocks.confirmDraft.mockResolvedValue({ success: true, data: { journeyId: 'journey-claude' } })
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    expect(screen.getByRole('button', { name: 'Provider and model settings' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Provider and model settings' }))
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('ChatGPT')
    await chooseOption(user, 'Provider', 'Claude Code')
    await chooseOption(user, 'Model', 'Claude Sonnet')
    const effort = screen.getByRole('slider', { name: 'Effort' })
    fireEvent.change(effort, { target: { value: '3' } })
    expect(effort).toHaveAttribute('aria-valuetext', 'High')
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check checkout.')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/journey-claude?project=project-1'))
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        managedWorkerProvider: 'CLAUDE_CODE',
        managedWorkerModel: 'sonnet',
        managedWorkerEffort: 'high',
      }),
      'project-1',
    )
    expect(mocks.confirmDraft).toHaveBeenCalledOnce()
  })

  it('offers one free-text brief and starts without mandatory configuration or a separate review', async () => {
    mocks.confirmDraft.mockResolvedValue({ success: true, data: { journeyId: 'journey-1' } })
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project one" />)
    expect(screen.getByRole('heading', { level: 1, name: 'What would you like to check?' })).toBeVisible()
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    await user.type(screen.getByLabelText('What do you want to validate?'), 'A shopper can submit an order.')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/journey-1?project=project%20one'))
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: { objective: 'A shopper can submit an order.' },
      }),
      'project one',
    )
    expect(mocks.confirmDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draftId: 'draft-1',
        requirementHash: expect.stringMatching(/^sha256:/),
      }),
      'project one',
    )
  })

  it('keeps a draft editable while the selected provider needs setup', async () => {
    const user = userEvent.setup()
    render(
      <QualityJourneyCreateForm
        projectId="project-1"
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
              reason: 'Cursor needs your sign-in.',
              actionLabel: 'Sign in to Cursor',
              settingsHref: '/settings/agent-setup?provider=CURSOR',
            },
          },
        }}
      />,
    )
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Check checkout.')
    await chooseOption(user, 'Provider', 'Claude Code')
    expect(screen.getByText('Claude Code needs your sign-in.')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Sign in to Claude Code' })).toHaveAttribute(
      'href',
      '/settings/agent-setup?provider=CLAUDE_CODE',
    )
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
    expect(mocks.createDraft).not.toHaveBeenCalled()
    expect(mocks.confirmDraft).not.toHaveBeenCalled()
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
    await user.click(screen.getByRole('button', { name: 'Reset effort' }))
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalled())
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ managedWorkerModel: null, managedWorkerEffort: null }),
      'project-1',
      true,
    )
  })

  it('saves the latest partial brief when requested without starting a Journey', async () => {
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    await user.type(screen.getByLabelText('What do you want to validate?'), 'First thought, refined before saving.')
    expect(mocks.createDraft).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledOnce())
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: { objective: 'First thought, refined before saving.' },
      }),
      'project-1',
    )
    expect(mocks.confirmDraft).not.toHaveBeenCalled()
  })

  it('does not create a draft merely by visiting', () => {
    render(<QualityJourneyCreateForm projectId="project-1" />)
    expect(mocks.createDraft).not.toHaveBeenCalled()
    expect(screen.getByText(/drafts save when you leave/i)).toBeInTheDocument()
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
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledOnce())
    expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: { objective: 'Verify the confirmation page.', context: JSON.stringify(reference) },
      }),
      'project-1',
    )
    expect(mocks.confirmDraft).not.toHaveBeenCalled()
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
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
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
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalled())
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requirement: { objective: 'Check the checkout title.', context: JSON.stringify(reference) },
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

  it('offers save recovery and prevents starting over a conflicting version', async () => {
    mocks.createDraft.mockResolvedValueOnce({ success: false, error: 'A newer saved version exists.' })
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Keep this edit.')
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByRole('button', { name: 'Load saved version' }, { timeout: 1500 })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry save' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save my edits as a new draft' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
  })

  it.each(['in the form', 'after leaving'])('downloads the unsaved chat edits on conflict %s', async location => {
    const user = userEvent.setup()
    const conflict = { success: false, status: 409, error: 'Confirmed or archived drafts cannot be saved.' }
    mocks.saveDraft.mockResolvedValueOnce(conflict)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => conflict }))
    const createObjectURL = vi.fn<(blob: Blob) => string>().mockReturnValue('blob:fixture')
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL
        static revokeObjectURL = vi.fn()
      },
    )
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      const view = render(
        <QualityJourneyCreateForm
          projectId="project-1"
          conversationHref="/conversations/fixture?project=project-1"
          draft={{
            id: 'draft-1',
            version: 1,
            draftHash: 'fixture',
            currentStep: 0,
            requirement: { objective: 'Check checkout', excludedScope: ['Refunds'] },
          }}
        />,
      )
      await user.type(screen.getByLabelText('What do you want to validate?'), ' in French.')
      if (location === 'in the form') {
        await user.click(screen.getByRole('button', { name: 'Save draft' }))
        expect(await screen.findByRole('button', { name: 'Discard my edits and reload' })).toBeVisible()
        expect(screen.getByRole('button', { name: 'Start journey' })).toBeDisabled()
      } else {
        view.unmount()
        await waitFor(() => expect(mocks.toast).toHaveBeenCalled())
        render(mocks.toast.mock.lastCall![0].action)
      }
      await user.click(await screen.findByRole('button', { name: 'Download my edits' }))
      const [blob] = createObjectURL.mock.calls[0]
      const reader = new FileReader()
      const contents = new Promise(resolve => {
        reader.onload = () => resolve(reader.result)
      })
      reader.readAsText(blob)
      expect(JSON.parse(String(await contents))).toMatchObject({
        requirement: { objective: 'Check checkout in French.', excludedScope: ['Refunds'] },
        managedWorkerProvider: 'CHATGPT',
      })
      expect(click).toHaveBeenCalledOnce()
      expect(screen.getByRole('button', { name: 'Download my edits' })).toBeVisible()
      expect(mocks.push).not.toHaveBeenCalled()
      expect(mocks.confirmDraft).not.toHaveBeenCalled()
      expect(mocks.createDraft).not.toHaveBeenCalled()
    } finally {
      click.mockRestore()
    }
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
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalled())
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requirement: { ...requirement, objective: 'Updated goal' },
      }),
      'project-1',
      true,
    )
  })

  it('shows a creation error and preserves the brief for retry', async () => {
    mocks.confirmDraft.mockResolvedValue({ success: false, error: 'The active project no longer exists.' })
    const user = userEvent.setup()
    render(<QualityJourneyCreateForm projectId="project-1" />)
    await user.type(screen.getByLabelText('What do you want to validate?'), 'Checkout')
    await user.click(screen.getByRole('button', { name: 'Start journey' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The active project no longer exists.')
    expect(screen.getByLabelText('What do you want to validate?')).toHaveValue('Checkout')
    expect(mocks.push).not.toHaveBeenCalled()
  })

  it('offers archived drafts a restore path', async () => {
    mocks.restoreDraft.mockResolvedValue({ success: true, data: { draft: { id: 'draft-1' } } })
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
    expect(mocks.restoreDraft).toHaveBeenCalledWith({ draftId: 'draft-1', expectedVersion: 3 }, 'project-1')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})
