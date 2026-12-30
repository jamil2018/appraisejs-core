// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActionEditor } from '@/types/action-editor'
import { createHumanStepDraft } from '@/lib/step-definition/action-draft-definition'
import { StepDefinitionDraftEditor } from './step-definition-draft-editor'

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  toast: vi.fn(),
  create: vi.fn(),
  revise: vi.fn(),
  try: vi.fn(),
  publish: vi.fn(),
  read: vi.fn(),
  review: vi.fn(),
  saveArtifact: vi.fn(),
  validate: vi.fn(),
  openEditor: vi.fn(),
  closeEditor: vi.fn(),
  changes: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: mocks.replace }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  createStepDefinitionDraftAction: mocks.create,
  reviseStepDefinitionDraftAction: mocks.revise,
  tryStepDefinitionDraftAction: mocks.try,
  publishStepDefinitionDraftAction: mocks.publish,
  readStepDefinitionDraftAction: mocks.read,
  reviewStepDefinitionDraftAction: mocks.review,
  saveStepDefinitionDraftArtifactAction: mocks.saveArtifact,
  validateStepDefinitionDraftAction: mocks.validate,
  openActionInEditorAction: mocks.openEditor,
  closeActionEditorAction: mocks.closeEditor,
}))
vi.mock('./step-definition-code-editor', () => ({
  StepDefinitionCodeEditor: ({
    onChange,
    readOnly,
    value,
  }: {
    onChange: (value: string) => void
    readOnly?: boolean
    value: string
  }) => (
    <textarea
      aria-label="Action code"
      readOnly={readOnly}
      value={value}
      onChange={event => onChange(event.target.value)}
    />
  ),
}))

const environments = [{ id: 'environment-1', name: 'Staging', baseUrl: 'https://staging.example' }]
const vscode: ActionEditor = { id: 'vscode', name: 'VS Code' }
const ok = (data: unknown) => ({ success: true, status: 200, data })

/** Stands in for the server: one draft whose revision goes up as it does there. */
let stored: { revision: number; definition: ReturnType<typeof createHumanStepDraft> }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.create.mockImplementation(async definition => {
    stored = { revision: 1, definition }
    return ok({ id: 'draft-1', revision: 1 })
  })
  mocks.revise.mockImplementation(async ({ definition }) => {
    stored = { revision: stored.revision + 1, definition }
    return ok({ id: 'draft-1', revision: stored.revision })
  })
  mocks.saveArtifact.mockImplementation(async ({ artifact }) => ok({ handlerSource: artifact.handlerSource }))
  mocks.try.mockImplementation(async () => {
    const execution = {
      ...stored.definition.execution,
      sourceHash: `sha256:${'1'.repeat(64)}`,
      compiledHash: `sha256:${'2'.repeat(64)}`,
    } as typeof stored.definition.execution
    stored = { revision: stored.revision + 1, definition: { ...stored.definition, execution } }
    return ok({ revision: stored.revision, diagnostics: [], conformance: { passed: true }, tries: [] })
  })
  mocks.read.mockImplementation(async () => ok({ id: 'draft-1', ...stored }))
  mocks.validate.mockResolvedValue(ok({ valid: true }))
  mocks.review.mockResolvedValue(ok({}))
  mocks.publish.mockResolvedValue(
    ok({ step: { id: 'custom.greet', version: '1' }, definitionHash: `sha256:${'a'.repeat(64)}` }),
  )
  mocks.openEditor.mockResolvedValue(ok(vscode))
  mocks.closeEditor.mockResolvedValue(ok(null))
  mocks.changes.mockResolvedValue({ editor: vscode, handlerSource: null })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: mocks.changes })),
  )
})
afterEach(() => vi.unstubAllGlobals())

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const code = () => screen.getByLabelText('Action code')
const writeCode = (value: string) => fireEvent.change(code(), { target: { value } })

/** Names the action, gives it a sentence and writes its code. */
async function write(user: ReturnType<typeof userEvent.setup>, sentence = 'I greet {person}') {
  fireEvent.change(screen.getByLabelText('Action name'), { target: { value: 'Greet' } })
  await user.click(screen.getByRole('tab', { name: 'Sentence and inputs' }))
  fireEvent.change(screen.getByLabelText('How it reads in a test'), { target: { value: sentence } })
  writeCode('written code')
}

async function writeAndPass(user: ReturnType<typeof userEvent.setup>) {
  await write(user)
  await user.click(button('Try it'))
  expect(await screen.findByText('Tried and passed')).toBeInTheDocument()
}

describe('StepDefinitionDraftEditor', () => {
  it('saves a draft once it has a name and a sentence, without storing starter code nobody wrote', async () => {
    const user = userEvent.setup()
    const onCreated = vi.fn()
    render(<StepDefinitionDraftEditor environments={environments} onCreated={onCreated} />)
    expect(button('Save draft')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Action name'), { target: { value: 'Greet a person' } })
    await user.click(button('Add the sentence tests will use'))
    fireEvent.change(screen.getByLabelText('How it reads in a test'), { target: { value: 'I greet {person}' } })
    await user.click(button('Save draft'))

    expect(await screen.findByText('Draft, saved')).toBeInTheDocument()
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: expect.objectContaining({ id: 'custom.greet-a-person', version: '1' }),
        human: expect.objectContaining({ signature: 'I greet {person}' }),
      }),
    )
    expect(onCreated).toHaveBeenCalledWith('draft-1')
    expect(mocks.saveArtifact).not.toHaveBeenCalled()
    expect(button('Try it')).toBeDisabled()
  })

  it('opens a Chat proposal for editing and saves nothing until the person does', async () => {
    const user = userEvent.setup()
    const scope = { projectId: 'project-a', conversationId: 'chat-id', messageId: 'offer-id' }
    const prefill = {
      kind: 'step-definition' as const,
      title: 'Check receipt label',
      description: 'Read the receipt label.',
      signature: 'I check the receipt label',
    }
    render(<StepDefinitionDraftEditor proposal={{ scope, prefill }} />)
    const name = screen.getByLabelText('Action name')
    expect(name).toHaveFocus()
    expect(name).toHaveValue('Check receipt label')
    expect(screen.getByLabelText('What it does')).toHaveValue('Read the receipt label.')
    expect(screen.getByLabelText('How it reads in a test')).toHaveValue('I check the receipt label')
    expect(mocks.create).not.toHaveBeenCalled()

    fireEvent.change(name, { target: { value: 'Read the label' } })
    await user.click(button('Save draft'))
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ intent: expect.objectContaining({ title: 'Read the label' }) }),
      scope,
    )
  })

  it('tries every example, then publishes only after the person says they read the code', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionDraftEditor environments={environments} />)
    await write(user)
    fireEvent.change(screen.getByLabelText('person'), { target: { value: 'Ada' } })
    await user.click(button('Add another example'))
    fireEvent.change(within(screen.getByRole('group', { name: 'Example 2' })).getByLabelText('person'), {
      target: { value: 'Grace' },
    })
    fireEvent.change(screen.getByLabelText('Page to open first'), { target: { value: '/people' } })
    expect(button('Review and publish')).toBeDisabled()
    await user.click(button('Try it'))

    expect(await screen.findByText('Tried and passed')).toBeInTheDocument()
    expect(mocks.saveArtifact).toHaveBeenCalledWith({
      draftId: 'draft-1',
      expectedRevision: 1,
      artifact: {
        handlerSource: 'written code',
        examples: [
          { name: 'Example 1', inputs: { person: 'Ada' } },
          { name: 'Example 2', inputs: { person: 'Grace' } },
        ],
      },
    })
    expect(mocks.try).toHaveBeenCalledWith({
      draftId: 'draft-1',
      expectedRevision: 1,
      target: { environmentId: 'environment-1', path: '/people' },
    })

    await user.click(button('Review and publish'))
    const publish = await screen.findByRole('button', { name: 'Publish' })
    expect(publish).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'I’ve read the code' }))
    await user.click(publish)
    expect(await screen.findByText('Action published')).toBeInTheDocument()
    expect(mocks.review).toHaveBeenCalledWith({ draftId: 'draft-1', expectedRevision: 2 })
    expect(mocks.publish).toHaveBeenCalledWith({ draftId: 'draft-1', expectedRevision: 2 })
  })

  it('asks for a new try after the code or an example changes', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionDraftEditor environments={environments} />)
    await writeAndPass(user)
    writeCode('other code')
    expect(button('Review and publish')).toBeDisabled()

    await user.click(button('Try it'))
    expect(await screen.findByText('Tried and passed')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('person'), { target: { value: 'Grace' } })
    expect(button('Review and publish')).toBeDisabled()
    expect(screen.getByText('Try it before you publish')).toBeInTheDocument()
  })

  it('shows what failed in a try, and clears it once it passes', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionDraftEditor environments={environments} />)
    await write(user)
    const failure = { name: 'Example 1', passed: false, durationMs: 9, error: 'Expected Blue', line: 6, logs: [] }
    mocks.try.mockImplementationOnce(async () =>
      ok({ revision: (stored.revision += 1), diagnostics: [], conformance: { passed: false }, tries: [failure] }),
    )
    await user.click(button('Try it'))
    const result = await screen.findByRole('region', { name: 'Result of Example 1' })
    expect(within(result).getByRole('heading')).toHaveTextContent('Example 1 failed on line 6')
    expect(within(result).getByText('Expected Blue')).toBeVisible()
    expect(button('Review and publish')).toBeDisabled()

    await user.click(button('Try it'))
    expect(await screen.findByText('Tried and passed')).toBeInTheDocument()
    expect(screen.queryByText('Expected Blue')).not.toBeInTheDocument()
  })

  it('keeps half-typed JSON in the example and waits for it to be valid', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionDraftEditor environments={environments} />)
    await write(user, 'I send {payload}')
    await user.click(screen.getByRole('combobox', { name: 'Type of payload' }))
    await user.click(await screen.findByRole('option', { name: 'JSON data' }))
    const example = screen.getByLabelText('payload')
    fireEvent.change(example, { target: { value: '{"name":' } })
    expect(example).toHaveValue('{"name":')
    expect(button('Try it')).toBeDisabled()
    expect(button('Save draft')).toBeDisabled()

    fireEvent.change(example, { target: { value: '{"name":"Ada"}' } })
    await user.click(button('Try it'))
    expect(await screen.findByText('Tried and passed')).toBeInTheDocument()
    expect(stored.definition.agent.examples[0]?.inputs).toEqual({ payload: { name: 'Ada' } })
  })

  it('checks an action that combines others, which has no code to write', async () => {
    const user = userEvent.setup()
    const definition = createHumanStepDraft()
    definition.intent.title = 'Open checkout'
    definition.human.signature = 'I view checkout'
    const step = { id: 'browser.navigation.goto', version: '1.0.0', definitionHash: `sha256:${'a'.repeat(64)}` }
    definition.execution = { kind: 'composition', steps: [{ step, inputs: {} }] }
    render(<StepDefinitionDraftEditor initialDraft={{ id: 'draft-1', revision: 1, definition }} />)
    mocks.validate.mockResolvedValueOnce(ok({ valid: false, blockers: [{ message: 'Missing child input' }] }))

    await user.click(button('Check it'))
    await waitFor(() => expect(mocks.validate).toHaveBeenCalled())
    expect(await screen.findByText('Missing child input')).toBeVisible()
    expect(button('Review and publish')).toBeDisabled()
    await user.click(button('Check it'))
    await waitFor(() => expect(button('Review and publish')).toBeEnabled())
    expect(mocks.saveArtifact).not.toHaveBeenCalled()
  })

  describe('with the code open in another editor', () => {
    it('keeps a passed try when nothing changed, and locks the code here', async () => {
      const user = userEvent.setup()
      render(<StepDefinitionDraftEditor environments={environments} editors={[vscode]} />)
      await writeAndPass(user)
      const saves = mocks.saveArtifact.mock.calls.length
      await user.click(screen.getByRole('tab', { name: 'Code' }))
      await user.click(button('Open in VS Code'))

      expect(await screen.findByText('Open in VS Code.')).toBeInTheDocument()
      expect(mocks.openEditor).toHaveBeenCalledWith({ draftId: 'draft-1', editorId: 'vscode' })
      expect(mocks.saveArtifact).toHaveBeenCalledTimes(saves)
      expect(code()).toHaveAttribute('readonly')
      expect(button('Review and publish')).toBeEnabled()

      await user.click(button('Edit here instead'))
      await waitFor(() => expect(code()).not.toHaveAttribute('readonly'))
      expect(mocks.closeEditor).toHaveBeenCalledWith('draft-1')
    })

    it('brings a save in through the normal draft save and asks for a new try', async () => {
      const user = userEvent.setup()
      render(<StepDefinitionDraftEditor environments={environments} editors={[vscode]} />)
      await writeAndPass(user)
      await user.click(screen.getByRole('tab', { name: 'Code' }))
      await user.click(button('Open in VS Code'))
      await screen.findByText('Open in VS Code.')

      mocks.changes.mockResolvedValueOnce({ editor: vscode, handlerSource: 'edited elsewhere' })
      fireEvent.focus(window)
      await waitFor(() => expect(code()).toHaveValue('edited elsewhere'))
      expect(mocks.saveArtifact).toHaveBeenLastCalledWith(
        expect.objectContaining({
          expectedRevision: 2,
          artifact: expect.objectContaining({ handlerSource: 'edited elsewhere' }),
        }),
      )
      expect(button('Review and publish')).toBeDisabled()
    })

    it('does not open the review on code that arrived a moment ago', async () => {
      const user = userEvent.setup()
      render(<StepDefinitionDraftEditor environments={environments} editors={[vscode]} />)
      await writeAndPass(user)
      await user.click(screen.getByRole('tab', { name: 'Code' }))
      await user.click(button('Open in VS Code'))
      await screen.findByText('Open in VS Code.')
      await waitFor(() => expect(mocks.changes).toHaveBeenCalled())

      mocks.changes.mockResolvedValueOnce({ editor: vscode, handlerSource: 'edited elsewhere' })
      await user.click(button('Review and publish'))
      await waitFor(() => expect(code()).toHaveValue('edited elsewhere'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })
})
