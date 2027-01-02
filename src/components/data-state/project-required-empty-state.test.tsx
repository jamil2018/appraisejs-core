// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { registerTargetProjectAction } from '@/actions/target-project/target-project-actions'
import ProjectRequiredEmptyState from './project-required-empty-state'

const replace = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))
vi.mock('@/actions/target-project/target-project-actions', () => ({
  registerTargetProjectAction: vi.fn(),
}))

describe('ProjectRequiredEmptyState', () => {
  it('explains the project requirement and opens registration', async () => {
    const user = userEvent.setup()
    render(<ProjectRequiredEmptyState />)

    expect(screen.getByRole('heading', { name: 'Create your first project' })).toBeInTheDocument()
    expect(screen.getByText(/before it can show dashboard metrics or project data/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Register project' }))

    expect(screen.getByRole('dialog', { name: 'Register project' })).toBeInTheDocument()
  })

  it('registers and switches to a project with a local environment without a pasted path', async () => {
    const user = userEvent.setup()
    const targetProjectId = '00000000-0000-4000-8000-000000000001'
    vi.mocked(registerTargetProjectAction).mockResolvedValue({ status: 200, success: true, data: { targetProjectId } })
    render(<ProjectRequiredEmptyState />)

    await user.click(screen.getByRole('button', { name: 'Register project' }))
    expect(screen.getByRole('button', { name: 'Local app', pressed: true })).toBeInTheDocument()
    expect(screen.queryByLabelText(/absolute workspace path/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/initialize git/i)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Project name'), 'Receipt demo')
    await user.type(screen.getByLabelText('Local app URL (optional)'), 'http://127.0.0.1:44151/checkout')
    expect(screen.getByLabelText('Environment name')).toHaveValue('Local')
    await user.click(screen.getByRole('button', { name: 'Register project' }))

    expect(registerTargetProjectAction).toHaveBeenCalledWith({
      managedWorkspaceId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      displayName: 'Receipt demo',
      automationFramework: 'PLAYWRIGHT',
      description: '',
      environment: { name: 'Local', baseUrl: 'http://127.0.0.1:44151/checkout' },
    })
    expect(replace).toHaveBeenCalledWith(`/quality-journeys/new?project=${targetProjectId}`)
  })
  it('keeps a registration failure focused inside the dialog until the draft changes', async () => {
    const user = userEvent.setup()
    vi.mocked(registerTargetProjectAction).mockResolvedValueOnce({
      status: 409,
      success: false,
      message: 'Loopback origin is already reserved.',
    })
    render(<ProjectRequiredEmptyState />)
    await user.click(screen.getByRole('button', { name: 'Register project' }))
    const name = screen.getByLabelText('Project name')
    await user.type(name, 'Checkout')
    const url = screen.getByLabelText('Local app URL (optional)')
    await user.type(url, 'http://127.0.0.1:3200')
    await user.click(screen.getByRole('button', { name: 'Register project' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveFocus()
    expect(screen.getByRole('dialog')).toContainElement(alert)
    expect(url).toHaveAccessibleDescription('Loopback origin is already reserved.')
    expect(name).toHaveValue('Checkout')
    await user.type(url, '{End}{Backspace}')
    expect(alert).not.toBeInTheDocument()
  })

  it('sends only a URL and optional metadata when registering a remote app', async () => {
    const user = userEvent.setup()
    const targetProjectId = '00000000-0000-4000-8000-000000000002'
    vi.mocked(registerTargetProjectAction).mockResolvedValueOnce({
      status: 200,
      success: true,
      data: { targetProjectId },
    })
    render(<ProjectRequiredEmptyState />)
    await user.click(screen.getByRole('button', { name: 'Register project' }))
    await user.click(screen.getByRole('button', { name: 'Remote app' }))
    expect(screen.queryByLabelText(/local app url|workspace path/i)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Remote app URL'), 'https://registration-fixture.test/landing')
    await user.click(screen.getByRole('button', { name: 'Register project' }))
    expect(registerTargetProjectAction).toHaveBeenLastCalledWith({
      url: 'https://registration-fixture.test/landing',
      displayName: undefined,
      automationFramework: 'PLAYWRIGHT',
      description: '',
    })
    expect(replace).toHaveBeenCalledWith(`/quality-journeys/new?project=${targetProjectId}`)
  })
})
