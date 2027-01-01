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

  it('filters actions by title, ID, parameter type or category', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    expect(screen.getByText('Open a page')).toBeInTheDocument()
    expect(screen.getByText('Check visibility')).toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: 'Search actions' }), 'assertions')

    expect(screen.queryByText('Open a page')).not.toBeInTheDocument()
    expect(screen.getByText('Check visibility')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('1 of 2 actions')
  })

  it('finds actions by parameter and return types', async () => {
    const user = userEvent.setup()
    render(
      <StepDefinitionRegistry
        definitions={[definitions[0]!, { ...definitions[1]!, outputs: [{ name: 'matched', type: 'boolean' }] }]}
        drafts={[]}
      />,
    )
    const search = screen.getByRole('searchbox', { name: 'Search actions' })
    await user.type(search, 'locator')
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByText('Check visibility')).toBeInTheDocument()
    await user.clear(search)
    await user.type(search, 'matched')
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByText('Check visibility')).toBeInTheDocument()
  })

  it('shows a useful zero-result state', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    await user.type(screen.getByRole('searchbox', { name: 'Search actions' }), 'missing operation')

    expect(screen.getByText('No action matches that')).toBeInTheDocument()
  })

  it('composes category and search filters and preserves them when switching views', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    const categoryFilter = screen.getByRole('combobox', { name: 'Filter by category' })
    await user.click(categoryFilter)
    const navigation = await screen.findByRole('option', { name: 'Navigation' })
    await user.click(navigation)
    await user.type(screen.getByRole('searchbox', { name: 'Search actions' }), 'open')
    expect(screen.getByRole('status')).toHaveTextContent('1 of 2 actions')
    expect(screen.getByText('Open a page')).toBeInTheDocument()
    expect(screen.queryByText('Check visibility')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Compact' }))
    expect(screen.getByRole('button', { name: 'Compact' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('combobox', { name: 'Filter by category' })).toHaveTextContent('Navigation')
    expect(screen.getByRole('searchbox', { name: 'Search actions' })).toHaveValue('open')
    expect(screen.getByText('Built in')).toBeInTheDocument()
  })

  it('shows only your own actions under Made by you', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} />)

    await user.click(screen.getByRole('combobox', { name: 'Filter by category' }))
    await user.click(await screen.findByRole('option', { name: 'Made by you' }))

    expect(screen.getByText('Check visibility')).toBeInTheDocument()
    expect(screen.queryByText('Open a page')).not.toBeInTheDocument()
  })

  it('switches from the example to a typed signature and copies only the chosen snippet', async () => {
    const user = userEvent.setup()
    render(
      <StepDefinitionRegistry
        definitions={[
          {
            ...definitions[0]!,
            signature: 'the {string} element should be active {boolean}',
            outputs: [{ name: 'active', type: 'boolean' }],
            inputs: [
              { name: 'elementName', type: 'locator', required: true },
              { name: 'isActive', type: 'boolean', required: true },
            ],
          },
        ]}
        drafts={[]}
      />,
    )

    const card = screen.getByRole('article')
    expect(card).toHaveTextContent('Parameters')
    expect(card).toHaveTextContent('Returns')
    expect(card).toHaveTextContent('const result = await openAPage({ elementName: "Submit button", isActive: true })')
    await user.click(within(card).getByRole('button', { name: 'Copy example for Open a page' }))
    expect(await navigator.clipboard.readText()).toContain('await openAPage(')
    await user.click(within(card).getByRole('button', { name: 'Signature' }))
    const signature = 'openAPage(input: { elementName: locator, isActive: boolean }): { active: boolean }'
    expect(card).toHaveTextContent(signature)
    await user.click(within(card).getByRole('button', { name: 'Copy signature for Open a page' }))
    expect(await navigator.clipboard.readText()).toBe(signature)
    expect(card).not.toHaveTextContent('When')
    expect(card).not.toHaveTextContent('the element name element')
  })

  it('shows native run limits on demand and marks optional parameters', async () => {
    const user = userEvent.setup()
    const note =
      'Available in reviewed independent native runs; managed Journey admission requires separate qualification.'
    const action = {
      ...definitions[0]!,
      reference: { ...definitions[0]!.reference, id: 'api.request.get' },
      title: 'Send API GET',
      groupId: 'api.request',
      description: 'Read items. ' + note,
      inputs: [{ name: 'queryJson', type: 'string' as const, required: false }],
    }
    render(<StepDefinitionRegistry definitions={[action]} drafts={[]} />)
    expect(screen.getByText('API request')).toBeVisible()
    expect(screen.getByText('Read items.')).toBeVisible()
    expect(screen.getByRole('article')).toHaveTextContent('queryJson?: string')
    expect(screen.queryByText(note)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Run support for Send API GET' }))
    expect(await screen.findByText(note)).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Run support for Send API GET' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('shows the library in pages and starts over when the search changes', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 40 }, (_, index) => ({
      ...definitions[0]!,
      reference: { ...definitions[0]!.reference, id: `browser.page.${index}` },
      title: `Open page ${index}`,
    }))
    render(<StepDefinitionRegistry definitions={many} drafts={[]} />)

    expect(screen.getAllByRole('article')).toHaveLength(12)
    await user.click(screen.getByRole('button', { name: 'Show 24 more' }))
    expect(screen.getAllByRole('article')).toHaveLength(36)
    await user.type(screen.getByRole('searchbox', { name: 'Search actions' }), 'open')
    expect(screen.getAllByRole('article')).toHaveLength(12)
  })

  it('focuses the exact reviewed version and requires explicit confirmation before creating a version draft', async () => {
    const user = userEvent.setup()
    const selected = definitions[1]!
    mocks.createVersion.mockResolvedValue({ status: 200, success: true, data: { id: 'version-draft' } })
    render(<StepDefinitionRegistry definitions={definitions} drafts={[]} selected={selected} projectId="project-a" />)
    const review = screen.getByRole('region', { name: 'Review this version' })
    expect(within(review).getByRole('heading')).toHaveFocus()
    expect(within(review).getByText('Check visibility v1')).toBeInTheDocument()
    expect(within(review).getByText('checkVisibility(input: { locator: locator }): void')).toBeInTheDocument()
    const start = within(review).getByRole('button', { name: 'Make a new version' })
    expect(mocks.createVersion).not.toHaveBeenCalled()
    await user.click(start)
    const dialog = screen.getByRole('dialog', { name: 'Make a new version' })
    expect(within(dialog).getByLabelText('New version')).toHaveValue('2')
    await user.keyboard('{Escape}')
    expect(mocks.createVersion).not.toHaveBeenCalled()
    expect(start).toHaveFocus()
    await user.click(start)
    await user.click(
      within(screen.getByRole('dialog', { name: 'Make a new version' })).getByRole('button', {
        name: 'Make a new version',
      }),
    )
    expect(mocks.createVersion).toHaveBeenCalledWith({
      stepId: selected.reference.id,
      version: selected.reference.version,
      expectedReferenceHash: selected.reference.definitionHash,
      expectedProjectId: 'project-a',
      newVersion: '2',
    })
    expect(mocks.push).toHaveBeenCalledWith('/actions/drafts/version-draft?project=project-a')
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

    await user.click(screen.getByRole('button', { name: 'Continue Open a page v2' }))
    expect(mocks.push).toHaveBeenCalledWith('/actions/drafts/00000000-0000-4000-8000-000000000001')

    await user.click(screen.getByRole('button', { name: 'Delete draft Open a page v2' }))
    await user.click(screen.getByRole('button', { name: 'Delete draft' }))
    expect(mocks.deleteDraft).toHaveBeenCalledWith({
      draftId: '00000000-0000-4000-8000-000000000001',
      expectedRevision: 4,
    })
    expect(mocks.refresh).toHaveBeenCalled()
  })
})
