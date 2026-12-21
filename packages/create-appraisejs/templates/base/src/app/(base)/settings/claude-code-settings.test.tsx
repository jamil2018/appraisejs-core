// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import { readClaudeCodeConnection } from '@/actions/provider-connection/claude-actions'
import type { ClaudeCodeCli } from '@/services/provider-connection/claude-code-cli'
import {
  bindClaudeCodeChatSender,
  bindClaudeCodeJourneySender,
} from '@/services/provider-connection/claude-code-journey-sender'
import { useClaudeFixtureHome } from '@/test/claude-fixture-home'
import { ClaudeCodeSettings } from './claude-code-settings'

const run = vi.hoisted(() => vi.fn<ClaudeCodeCli['run']>())
vi.mock('@/services/provider-connection/claude-code-cli', async original => ({
  ...(await original<typeof import('@/services/provider-connection/claude-code-cli')>()),
  resolveClaudeCodeCli: async () => ({ executableSha256: 'a'.repeat(64), run }),
}))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  invalidateManagedJourneyProviderChoices: vi.fn(),
  observeManagedJourneyProviderChoice: vi.fn(),
}))
vi.mock('@/services/coordinator/app-managed-journey-readiness', () => ({ observeNativeJourneyConnection: vi.fn() }))

test.for(['account', 'console'] as const)(
  'connects via %s in AI providers, dispatches Chat and Journey, then clears the profile',
  { timeout: 10_000 },
  async (method, context) => {
    await useClaudeFixtureHome(context)
    let loggedIn = false
    run.mockImplementation(async (command, options) => {
      if (command === 'login') {
        loggedIn = true
        options?.onLoginLaunch?.()
      }
      if (command === 'logout') loggedIn = false
      if (command === 'journey')
        return {
          exitCode: 0,
          output: JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            result: 'Hello',
            structured_output: { ready: true },
          }),
        }
      const status = {
        loggedIn,
        apiProvider: 'firstParty',
        ...(!loggedIn
          ? { authMethod: 'none' }
          : {
              email: 'fixture@example.test',
              orgId: 'fixture-org',
              ...(method === 'console'
                ? { authMethod: 'api_key', apiKeySource: '/login managed key' }
                : { authMethod: 'claude.ai', subscriptionType: 'pro' }),
            }),
      }
      return { exitCode: command === 'status' && !loggedIn ? 1 : 0, output: JSON.stringify(status) }
    })

    render(<ClaudeCodeSettings initialStatus={await readClaudeCodeConnection()} />)
    fireEvent.click(
      screen.getByRole('button', { name: method === 'console' ? /Connect via Console/ : 'Connect Claude Code' }),
    )
    const clear = await screen.findByRole('button', { name: 'Clear local connection' }, { timeout: 5000 })
    expect(screen.getByRole('status')).toHaveTextContent(
      method === 'console' ? /Console API billing/ : /Claude account/,
    )
    expect(run).toHaveBeenCalledWith('login', expect.objectContaining({ consoleLogin: method === 'console' }))
    const chat = await bindClaudeCodeChatSender()
    await expect(chat.run('Chat fixture', undefined, {}, undefined, undefined, vi.fn())).resolves.toBe('Hello')
    const journey = await bindClaudeCodeJourneySender()
    expect(journey.identity).toEqual(chat.identity)
    await expect(journey.run('Journey fixture', { type: 'object' })).resolves.toBe('{"ready":true}')
    fireEvent.click(clear)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clear local connection' }))
    await screen.findByText('Disconnected')
    expect(run.mock.calls.slice(-2).map(([cmd]) => cmd)).toEqual(['logout', 'status'])
    await expect(bindClaudeCodeChatSender()).rejects.toThrow('Connect Claude Code')
    await expect(bindClaudeCodeJourneySender()).rejects.toThrow('Connect Claude Code')
    expect(run.mock.calls.filter(([cmd]) => cmd !== 'status').map(([cmd]) => cmd)).toEqual([
      'login',
      'journey',
      'journey',
      'logout',
    ])
  },
)
