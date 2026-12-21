/** @vitest-environment jsdom */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import EnvironmentRegistry from './environment-registry'

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('@/actions/environments/environment-actions', () => ({
  deleteEnvironmentAction: vi.fn(),
}))

vi.mock('@/components/table/table-actions', () => ({
  default: ({ rowName, modifyLink }: { rowName: string; modifyLink: string }) => (
    <a href={modifyLink}>Edit {rowName}</a>
  ),
}))

const environments = [
  {
    id: 'local',
    name: 'Local',
    baseUrl: 'http://localhost:3000',
    expectedPageTitle: null,
    apiBaseUrl: 'http://localhost:3000/api',
    username: 'qa-user',
    passwordEnvironmentVariable: null,
    credentialState: 'NONE' as const,
    scopeVersion: 1,
    discoveryAuthTransitPolicyJson: null,
    createdAt: new Date('2026-07-01T10:00:00.000Z'),
    updatedAt: new Date('2026-07-02T10:00:00.000Z'),
  },
  {
    id: 'staging',
    name: 'Staging',
    baseUrl: 'https://staging.example.com',
    expectedPageTitle: null,
    apiBaseUrl: null,
    username: null,
    passwordEnvironmentVariable: null,
    credentialState: 'NONE' as const,
    scopeVersion: 1,
    discoveryAuthTransitPolicyJson: null,
    createdAt: new Date('2026-07-03T10:00:00.000Z'),
    updatedAt: new Date('2026-07-04T10:00:00.000Z'),
  },
]

describe('EnvironmentRegistry', () => {
  it('presents compact environment rows with expandable configuration details', async () => {
    const user = userEvent.setup()
    render(<EnvironmentRegistry environments={environments} />)

    expect(screen.getByRole('heading', { name: 'Environment registry' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Local' })).toBeVisible()
    for (const summary of screen.getAllByText('Configuration details')) await user.click(summary)
    expect(screen.getByText('http://localhost:3000/api')).toBeVisible()
    expect(screen.getByText('qa-user')).toBeVisible()
    expect(screen.getByText('Not configured')).toBeVisible()
    expect(screen.getByText('No username')).toBeVisible()

    expect(screen.getAllByRole('article')).toHaveLength(2)
  })

  it('filters environments by endpoint and reports an empty search state', async () => {
    const user = userEvent.setup()
    render(<EnvironmentRegistry environments={environments} />)

    const search = screen.getByRole('searchbox', { name: 'Search environments' })
    await user.type(search, 'staging.example.com')

    expect(screen.queryByRole('heading', { name: 'Local' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Staging' })).toBeVisible()

    await user.clear(search)
    await user.type(search, 'production')

    expect(screen.getByRole('heading', { name: 'No matching environments' })).toBeVisible()
  })

  it('identifies selected environments hidden by the current search', async () => {
    const user = userEvent.setup()
    render(<EnvironmentRegistry environments={environments} />)
    await user.click(screen.getByRole('checkbox', { name: 'Select Local' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search environments' }), 'staging')
    await user.click(screen.getByRole('button', { name: 'Delete selected environments' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('1 selected outside the current search')
    expect(dialog).toHaveTextContent('Local')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus())
  })

  it('keeps the displayed project on environment edit links', () => {
    render(<EnvironmentRegistry environments={environments} projectId="project-a" />)

    expect(screen.getByRole('link', { name: 'Edit Local' })).toHaveAttribute(
      'href',
      '/environments/modify/local?project=project-a',
    )
  })
})
