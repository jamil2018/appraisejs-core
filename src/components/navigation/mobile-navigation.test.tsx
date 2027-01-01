// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import MobileNavigation from './mobile-navigation'

const route = vi.hoisted(() => ({ pathname: '/dashboard' }))
vi.mock('next/navigation', () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('./nav-command', () => ({
  default: () => <button type="button">Search</button>,
}))

describe('MobileNavigation', () => {
  it('opens the compact navigation menu and marks the active route', async () => {
    const user = userEvent.setup()
    route.pathname = '/dashboard'
    render(<MobileNavigation />)

    await user.click(screen.getByRole('button', { name: 'Open navigation menu' }))

    expect(screen.getByRole('dialog', { name: 'Navigation menu' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Workspace' })).toHaveAttribute('href', '/dashboard')
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
  })
})

it('offers the same settings destinations on mobile with one active section', async () => {
  route.pathname = '/settings/appearance'
  const user = userEvent.setup()
  render(<MobileNavigation />)
  await user.click(screen.getByRole('button', { name: 'Open navigation menu' }))
  expect(screen.getAllByRole('link', { name: 'Settings' })).toHaveLength(1)
  expect(screen.getByRole('link', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Personal defaults' })).toHaveAttribute('href', '/settings')
  expect(screen.queryByRole('link', { name: 'Environments' })).toBeNull()
})

it('keeps environment editors under Workspace', async () => {
  route.pathname = '/environments/modify/env-1'
  const user = userEvent.setup()
  render(<MobileNavigation />)
  await user.click(screen.getByRole('button', { name: 'Open navigation menu' }))
  expect(screen.getByRole('link', { name: 'Workspace' })).toHaveAttribute('aria-current', 'true')
  expect(screen.getByRole('link', { name: 'Environments' })).toHaveAttribute('aria-current', 'page')
})
