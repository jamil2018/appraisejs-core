// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ read: vi.fn(), readArtifact: vi.fn(), editor: vi.fn() }))

vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  readStepDefinitionDraftAction: mocks.read,
  readStepDefinitionDraftArtifactAction: mocks.readArtifact,
}))
vi.mock('../../step-definition-draft-editor', () => ({
  StepDefinitionDraftEditor: (props: unknown) => {
    mocks.editor(props)
    return <div>Draft editor</div>
  },
}))

import ResumeStepDefinitionDraftPage from './page'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readArtifact.mockResolvedValue({ success: true, data: null })
})

describe('ResumeStepDefinitionDraftPage', () => {
  const request = { params: Promise.resolve({ draftId: 'draft-1' }), searchParams: Promise.resolve({}) }

  it('opens an accepted partial draft with its saved title and a recovery notice', async () => {
    mocks.read.mockResolvedValue({
      success: true,
      data: {
        id: 'draft-1',
        revision: 1,
        definition: {
          schemaVersion: '1',
          identity: { id: 'custom.qa.incomplete', version: '1', status: 'draft' },
          provenance: {
            creationMethod: 'human-form',
            createdBy: 'local-user',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          intent: { title: 'Incomplete step' },
        },
      },
    })

    render(await ResumeStepDefinitionDraftPage(request))

    expect(screen.getByText('Draft editor')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('saved revision stays unchanged')
    expect(mocks.editor.mock.calls[0]?.[0].initialDraft.definition).toMatchObject({
      intent: { title: 'Incomplete step' },
      inputs: [],
      outputs: [],
    })
  })

  it('shows malformed saved data without loading the editor or writing a revision', async () => {
    mocks.read.mockResolvedValue({
      success: true,
      data: { id: 'draft-1', revision: 1, definition: { schemaVersion: '1', outputs: 'invalid' } },
    })

    render(await ResumeStepDefinitionDraftPage(request))

    expect(screen.getByRole('alert')).toHaveTextContent('saved revision is unchanged')
    expect(screen.getByText('View saved definition')).toBeInTheDocument()
    expect(mocks.editor).not.toHaveBeenCalled()
  })
})
