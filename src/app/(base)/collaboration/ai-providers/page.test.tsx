// @vitest-environment jsdom

import { act, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

vi.mock('@/services/provider-connection/cursor-cli', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/provider-connection/cursor-cli')>()),
  prepareCursorSignIn: queries.prepare,
}))
const queries = vi.hoisted(() => ({
  prepare: vi.fn(),
  readClaude: vi.fn(),
  readGrok: vi.fn(),
  chat: vi.fn(),
  readChatGptConnection: vi.fn().mockResolvedValue({ state: 'review-mode' }),
}))
vi.mock('@/actions/provider-connection/claude-actions', () => ({
  readClaudeCodeConnection: queries.readClaude,
  beginClaudeCodeConnection: vi.fn(),
  cancelClaudeCodeConnection: vi.fn(),
  disconnectClaudeCodeConnection: vi.fn(),
}))
vi.mock('@/actions/provider-connection/cursor-actions', () => ({
  readCursorConnection: queries.readGrok,
  beginCursorConnection: vi.fn(),
  cancelCursorConnection: vi.fn(),
  disconnectCursorConnection: vi.fn(),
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
vi.mock('@/services/workspace-defaults/workspace-defaults-service', () => ({
  readPersonalDefaults: async () => ({}),
  readProjectDefaults: async () => ({}),
}))
vi.mock('../../settings/defaults-actions', () => ({ updatePersonalDefaults: vi.fn(), updateProjectDefaults: vi.fn() }))
vi.mock('../../settings/appearance-settings', () => ({ AppearanceSettings: () => null }))

import AiProvidersPage from './page'
import SettingsPage from '../../settings/page'

async function renderProviders(searchParams: Record<string, string> = {}) {
  const page = await AiProvidersPage({ searchParams: Promise.resolve(searchParams) })
  let view!: ReturnType<typeof render>
  await act(async () => {
    view = render(page)
  })
  return view
}

it('keeps provider management in Integrations without requiring a selected project', async () => {
  const settings = render(await SettingsPage({ searchParams: Promise.resolve({}) }))
  expect(screen.queryByRole('heading', { name: 'AI providers' })).toBeNull()
  settings.unmount()
  await renderProviders({})
  expect(queries.prepare).toHaveBeenCalledOnce()
  expect(screen.getByRole('heading', { name: 'AI providers' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute(
    'href',
    '/collaboration/ai-providers?provider=chatgpt',
  )
  expect(screen.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute('aria-current', 'page')
  expect(await screen.findByText(/ChatGPT is unavailable in this review/)).toBeVisible()
})

it('keeps an owned saved return when selecting a provider and drops foreign work', async () => {
  const id = '536af3cd-49ac-46d5-bce8-b32240451721'
  const returnTo = `/conversations/${id}?project=project-1`
  queries.chat.mockResolvedValueOnce({ id })
  const view = await renderProviders({ project: 'project-1', returnTo })
  expect(queries.chat).toHaveBeenCalledWith({ where: { id, targetProjectId: 'project-1' }, select: { id: true } })
  expect(screen.getByRole('link', { name: 'Return to chat' })).toHaveAttribute('href', returnTo)
  expect(
    new URL(
      screen.getByRole('link', { name: 'Grok Build' }).getAttribute('href')!,
      'http://appraise.local',
    ).searchParams.get('returnTo'),
  ).toBe(returnTo)
  view.unmount()
  await renderProviders({ project: 'project-2', returnTo })
  expect(screen.queryByRole('link', { name: 'Return to chat' })).toBeNull()
})

it('shows secure save failure in the normal AI providers page after the pending connection', async () => {
  vi.useFakeTimers()
  queries.readChatGptConnection
    .mockResolvedValueOnce({ state: 'verifying' })
    .mockResolvedValueOnce({ state: 'storage-unavailable' })
  try {
    await renderProviders({ provider: 'chatgpt' })
    expect(screen.getByRole('status')).toHaveTextContent('Finishing sign-in and checking secure storage.')
    await act(async () => vi.advanceTimersByTimeAsync(1800))
    expect(screen.getByRole('status')).toHaveTextContent('AppraiseJS couldn’t save or verify this connection')
    expect(screen.getByText('Secure storage unavailable')).toBeVisible()
    expect(screen.queryByText('Connected', { exact: true })).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['chatgpt', 'ChatGPT', 'openai', queries.readChatGptConnection],
  ['claude-code', 'Claude Code', 'claude', queries.readClaude],
  ['cursor', 'Grok Build', 'grok', queries.readGrok],
] as const)(
  'streams the %s check inside the selected card while navigation remains available',
  async (provider, name, icon, read) => {
    const check = Promise.withResolvers<{ state: string }>()
    read.mockReturnValueOnce(check.promise)
    await renderProviders({ provider })
    expect(screen.getByRole('status')).toHaveTextContent('Checking your ' + name + ' connection')
    expect(screen.getByRole('link', { name })).toHaveAttribute('aria-current', 'page')
    expect(within(screen.getByRole('navigation', { name: 'AI providers' })).getAllByRole('link')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /Connect|Clear local/ })).toBeNull()
    for (const element of [screen.getByRole('link', { name }), screen.getByRole('region', { name })]) {
      expect(element.querySelector('span[aria-hidden]')?.getAttribute('style')).toContain(
        '/journey-provider-icons/' + icon + '.svg',
      )
    }
    await act(async () => check.resolve({ state: 'connected' }))
    expect(screen.getByText('Connected')).toBeVisible()
    expect(screen.queryByText('Checking')).toBeNull()
  },
)

it('keeps navigation and offers a retry when a check fails', async () => {
  queries.readGrok.mockRejectedValueOnce(new Error('internal failure'))
  await renderProviders({ provider: 'cursor' })
  expect(screen.getByRole('status')).toHaveTextContent('Couldn’t check your Grok Build connection.')
  expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute(
    'href',
    '/collaboration/ai-providers?provider=cursor',
  )
})
