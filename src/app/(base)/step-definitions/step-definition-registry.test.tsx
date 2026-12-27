// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { StepDefinitionRegistry } from './step-definition-registry'
import type { StepDefinitionOption } from '@/types/step-definition-option'

const mocks = vi.hoisted(() => ({
  createVersion: vi.fn(),
  deleteDraft: vi.fn(),
  deprecate: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}))
vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  createStepDefinitionVersionDraftAction: mocks.createVersion,
  deleteStepDefinitionDraftAction: mocks.deleteDraft,
  deprecateStepDefinitionAction: mocks.deprecate,
}))

const definitions: StepDefinitionOption[] = [
  {
    reference: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:goto' },
    title: 'Open a page',
    description: 'Navigates to a URL.',
    signature: 'open {url}',
    keywordCompatibility: ['Given', 'When'],
    groupId: 'navigation',
    inputs: [{ name: 'url', type: 'string' as const, required: true }],
    sourceOwned: true,
  },
  {
    reference: { id: 'browser.assertions.visible', version: '1', definitionHash: 'sha256:visible' },
    title: 'Check visibility',
    description: 'Checks that a locator is visible.',
    signature: '{locator} is visible',
    keywordCompatibility: ['Then'],
    groupId: 'assertions',
    inputs: [{ name: 'locator', type: 'locator' as const, required: true }],
    sourceOwned: false,
  },
]

describe('StepDefinitionRegistry', () => {
  beforeEach(() => vi.clearAllMocks())

  it('filters ready definitions by title, ID, signature, or group', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    expect(screen.getByText('Open a page')).toBeInTheDocument()
    expect(screen.getByText('Check visibility')).toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: 'Search Step Definitions' }), 'assertions')

    expect(screen.queryByText('Open a page')).not.toBeInTheDocument()
    expect(screen.getByText('Check visibility')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1 of 2')
  })

  it('shows a useful zero-result state', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    await user.type(screen.getByRole('searchbox', { name: 'Search Step Definitions' }), 'missing operation')

    expect(screen.getByText(/No Step Definitions match/)).toBeInTheDocument()
  })

  it('composes category and search filters and preserves them when switching views', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    const categoryFilter = screen.getByRole('combobox', { name: 'Filter by category' })
    await user.click(categoryFilter)
    const navigation = await screen.findByRole('option', { name: 'navigation' })
    await user.click(navigation)
    await user.type(screen.getByRole('searchbox', { name: 'Search Step Definitions' }), 'open')
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1 of 2')
    expect(screen.getByText('Open a page')).toBeInTheDocument()
    expect(screen.queryByText('Check visibility')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Compact' }))
    expect(screen.getByRole('button', { name: 'Compact' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('combobox', { name: 'Filter by category' })).toHaveTextContent('navigation')
    expect(screen.getByRole('searchbox', { name: 'Search Step Definitions' })).toHaveValue('open')
    expect(screen.getByText('browser.navigation.goto@1')).toBeInTheDocument()
    expect(screen.getByText('Source managed')).toBeInTheDocument()
  })

  it('focuses the exact reviewed version and requires explicit confirmation before creating a version draft', async () => {
    const user = userEvent.setup()
    const selected = definitions[1]!
    mocks.createVersion.mockResolvedValue({ status: 200, success: true, data: { id: 'version-draft' } })
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} selected={selected} projectId="project-a" />)
    const review = screen.getByRole('region', { name: 'Review exact Step Definition version' })
    expect(within(review).getByRole('heading')).toHaveFocus()
    expect(within(review).getByText('Check visibility v1')).toBeInTheDocument()
    const start = within(review).getByRole('button', { name: 'Create a version draft' })
    expect(mocks.createVersion).not.toHaveBeenCalled()
    await user.click(start)
    const dialog = screen.getByRole('dialog', { name: 'Create a new version' })
    expect(within(dialog).getByLabelText('New version')).toHaveValue('2')
    await user.keyboard('{Escape}')
    expect(mocks.createVersion).not.toHaveBeenCalled()
    expect(start).toHaveFocus()
    await user.click(start)
    await user.click(screen.getByRole('button', { name: 'Create version draft' }))
    expect(mocks.createVersion).toHaveBeenCalledWith({
      stepId: selected.reference.id,
      version: selected.reference.version,
      expectedReferenceHash: selected.reference.definitionHash,
      expectedProjectId: 'project-a',
      newVersion: '2',
    })
    expect(mocks.push).toHaveBeenCalledWith('/step-definitions/drafts/version-draft?project=project-a')
  })

  it('resumes and deletes human drafts with optimistic revision protection', async () => {
    const user = userEvent.setup()
    mocks.deleteDraft.mockResolvedValue({ status: 200, success: true, data: { id: 'draft-1' } })
    render(
      <StepDefinitionRegistry
        definitions={definitions}
        drafts={[
          {
            id: '00000000-0000-4000-8000-000000000001',
            proposedStepId: 'custom.open',
            proposedVersion: '2',
            revision: 4,
            title: 'Open a page v2',
            updatedAt: '2026-07-26T00:00:00.000Z',
          },
        ]}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Resume' }))
    expect(mocks.push).toHaveBeenCalledWith('/step-definitions/drafts/00000000-0000-4000-8000-000000000001')

    await user.click(screen.getByRole('button', { name: 'Delete draft Open a page v2' }))
    await user.click(screen.getByRole('button', { name: 'Delete draft' }))
    expect(mocks.deleteDraft).toHaveBeenCalledWith({
      draftId: '00000000-0000-4000-8000-000000000001',
      expectedRevision: 4,
    })
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('shows an agent proposal in its project and resumes through the scoped review link', async () => {
    const user = userEvent.setup()
    render(
      <StepDefinitionRegistry
        definitions={definitions}
        projectId="project-a"
        drafts={[
          {
            id: '00000000-0000-4000-8000-000000000002',
            targetProjectId: 'project-a',
            agentProposal: true,
            proposedStepId: 'custom.agent-step',
            proposedVersion: '1',
            revision: 1,
            title: 'Agent step',
            updatedAt: '2026-12-28T00:00:00.000Z',
          },
        ]}
      />,
    )
    expect(screen.getByText(/Agent proposal for this project/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    expect(mocks.push).toHaveBeenCalledWith(
      '/step-definitions/drafts/00000000-0000-4000-8000-000000000002?project=project-a',
    )
  })

  it('does not label a project-bound version draft as an agent proposal', () => {
    render(
      <StepDefinitionRegistry
        definitions={definitions}
        projectId="project-a"
        drafts={[
          {
            id: '00000000-0000-4000-8000-000000000003',
            targetProjectId: 'project-a',
            proposedStepId: 'custom.version',
            proposedVersion: '2',
            revision: 1,
            title: 'Version draft',
            updatedAt: '2026-12-28T00:00:00.000Z',
          },
        ]}
      />,
    )
    expect(screen.queryByText(/Agent proposal for this project/)).not.toBeInTheDocument()
  })
})
