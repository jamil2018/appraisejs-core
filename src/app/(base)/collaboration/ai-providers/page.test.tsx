// @vitest-environment jsdom

import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const queries = vi.hoisted(() => ({
  chat: vi.fn(),
  readChatGptConnection: vi.fn().mockResolvedValue({ state: 'review-mode' }),
}))
vi.mock('@/config/db-config', () => ({ default: { projectConversation: { findFirst: queries.chat } } }))
vi.mock('@/lib/active-project', () => ({ readActiveProjectCookie: async () => null }))
vi.mock('@/services/target-project/target-project-service', () => ({
  resolveActiveProject: async ({ urlProjectId }: { urlProjectId?: string }) =>
    urlProjectId ? { id: urlProjectId } : null,
}))
vi.mock('@/actions/provider-connection/chatgpt-actions', () => ({
  readChatGptConnection: queries.readChatGptConnection,
  readChatGptProfiles: async () => [],
  beginChatGptConnection: vi.fn(),
  cancelChatGptConnection: vi.fn(),
  disconnectChatGptConnection: vi.fn(),
}))
vi.mock('../../settings/appearance-settings', () => ({ AppearanceSettings: () => null }))

import AiProvidersPage from './page'
import SettingsPage from '../../settings/page'

it('keeps provider management in Integrations without requiring a selected project', async () => {
  const settings = render(await SettingsPage({}))
  expect(screen.queryByRole('heading', { name: 'AI providers' })).toBeNull()
  settings.unmount()
  render(await AiProvidersPage({ searchParams: Promise.resolve({}) }))
  expect(screen.getByRole('heading', { name: 'AI providers' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute(
    'href',
    '/collaboration/ai-providers?provider=chatgpt',
  )
  expect(screen.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('region', { name: 'ChatGPT' })).toHaveTextContent('ChatGPT is unavailable in this review')
})

it('keeps an owned saved return when selecting a provider and drops foreign work', async () => {
  const id = '536af3cd-49ac-46d5-bce8-b32240451721'
  const returnTo = `/conversations/${id}?project=project-1`
  queries.chat.mockResolvedValueOnce({ id })
  const view = render(await AiProvidersPage({ searchParams: Promise.resolve({ project: 'project-1', returnTo }) }))
  expect(queries.chat).toHaveBeenCalledWith({ where: { id, targetProjectId: 'project-1' }, select: { id: true } })
  expect(screen.getByRole('link', { name: 'Return to chat' })).toHaveAttribute('href', returnTo)
  expect(
    new URL(
      screen.getByRole('link', { name: 'Grok Build' }).getAttribute('href')!,
      'http://appraise.local',
    ).searchParams.get('returnTo'),
  ).toBe(returnTo)
  view.unmount()
  render(await AiProvidersPage({ searchParams: Promise.resolve({ project: 'project-2', returnTo }) }))
  expect(screen.queryByRole('link', { name: 'Return to chat' })).toBeNull()
})

it('shows secure save failure in the normal AI providers page after the pending connection', async () => {
  vi.useFakeTimers()
  queries.readChatGptConnection
    .mockResolvedValueOnce({ state: 'verifying' })
    .mockResolvedValueOnce({ state: 'storage-unavailable' })
  try {
    render(await AiProvidersPage({ searchParams: Promise.resolve({ provider: 'chatgpt' }) }))
    expect(screen.getByRole('status')).toHaveTextContent('Finishing sign-in and checking secure storage.')
    await act(async () => vi.advanceTimersByTimeAsync(1800))
    expect(screen.getByRole('status')).toHaveTextContent('AppraiseJS couldn’t save or verify this connection')
    expect(screen.getByText('Secure storage unavailable')).toBeVisible()
    expect(screen.queryByText('Connected', { exact: true })).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})
