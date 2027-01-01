// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listDrafts: vi.fn(),
  listReady: vi.fn(),
  activeProject: vi.fn(),
}))

vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.activeProject }))
vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  listReadyStepDefinitionOptionsAction: mocks.listReady,
  listStepDefinitionDraftsAction: mocks.listDrafts,
}))
vi.mock('./step-definition-registry', () => ({
  StepDefinitionRegistry: ({ definitions, drafts }: { definitions: unknown[]; drafts: unknown[] }) => (
    <div>
      Registry: {definitions.length} ready, {drafts.length} drafts
    </div>
  ),
}))

import StepDefinitionsPage from './page'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.activeProject.mockResolvedValue({ id: 'project-a' })
})

describe('StepDefinitionsPage', () => {
  it('renders ready definitions and resumable drafts together', async () => {
    mocks.listReady.mockResolvedValue({ status: 200, success: true, data: [{ reference: { id: 'custom.open' } }] })
    mocks.listDrafts.mockResolvedValue({ status: 200, success: true, data: [{ id: 'draft-1' }] })

    render(await StepDefinitionsPage())

    expect(screen.getByText('Registry: 1 ready, 1 drafts')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Create action' })).toHaveAttribute(
      'href',
      '/actions/create?project=project-a',
    )
  })

  it('uses the project in the page URL for the creation link', async () => {
    mocks.listReady.mockResolvedValue({ status: 200, success: true, data: [] })
    mocks.listDrafts.mockResolvedValue({ status: 200, success: true, data: [] })
    render(await StepDefinitionsPage({ searchParams: Promise.resolve({ project: 'project-b' }) }))
    expect(mocks.activeProject).toHaveBeenCalledWith('project-b')
  })

  it('renders the creation empty state only when both collections are empty', async () => {
    mocks.listReady.mockResolvedValue({ status: 200, success: true, data: [] })
    mocks.listDrafts.mockResolvedValue({ status: 200, success: true, data: [] })

    render(await StepDefinitionsPage())

    expect(screen.getByText('No actions yet')).toBeInTheDocument()
  })

  it('renders a bounded error when either collection fails', async () => {
    mocks.listReady.mockResolvedValue({ status: 500, success: false, error: 'Registry unavailable.' })
    mocks.listDrafts.mockResolvedValue({ status: 200, success: true, data: [] })

    render(await StepDefinitionsPage())

    expect(screen.getByRole('alert')).toHaveTextContent('Registry unavailable.')
  })
})
