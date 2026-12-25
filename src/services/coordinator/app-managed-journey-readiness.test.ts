import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ inspectCodex: vi.fn(), claudeStatus: vi.fn(), cursorStatus: vi.fn() }))

vi.mock('@/lib/quality-journey/codex-app-server/managed-analysis-sender', () => ({
  inspectManagedCodexPrerequisites: mocks.inspectCodex,
}))
vi.mock('@/services/provider-connection/claude-code-connection-service', () => ({
  getClaudeCodeConnection: mocks.claudeStatus,
}))
vi.mock('@/services/provider-connection/cursor-connection-service', () => ({
  getCursorConnection: mocks.cursorStatus,
}))

import { getManagedJourneyProviderReadiness } from './app-managed-journey-readiness'

const scope = {
  targetProjectId: 'project-1',
  returnTo: '/quality-journeys/new?project=project-1',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
  mocks.inspectCodex.mockResolvedValue({ usableForDispatch: true, state: 'candidate' })
  mocks.claudeStatus.mockResolvedValue({ state: 'connected' })
  mocks.cursorStatus.mockResolvedValue({ state: 'connected' })
})
afterEach(() => vi.unstubAllEnvs())

it('reports all three providers ready only after their read-only preflights pass', async () => {
  const result = await getManagedJourneyProviderReadiness(scope)
  expect(result.CODEX.ready).toBe(true)
  expect(result.CLAUDE_CODE.ready).toBe(true)
  expect(result.CURSOR.ready).toBe(true)
  expect(mocks.inspectCodex).toHaveBeenCalledOnce()
  expect(mocks.claudeStatus).toHaveBeenCalledOnce()
  expect(mocks.cursorStatus).toHaveBeenCalledOnce()
})

it('makes a ready Codex available by default and only probes Claude Code when enabled', async () => {
  vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', undefined)
  const result = await getManagedJourneyProviderReadiness(scope)
  expect(result.CODEX).toMatchObject({ ready: true, state: 'ready' })
  expect(result.CLAUDE_CODE).toMatchObject({ ready: false, state: 'unavailable', actionLabel: 'See options' })
  expect(result.CURSOR).toMatchObject({ ready: true, state: 'ready' })
  expect(mocks.inspectCodex).toHaveBeenCalledOnce()
  expect(mocks.claudeStatus).not.toHaveBeenCalled()
})

it('does not offer setup for a provider this computer cannot run', async () => {
  mocks.claudeStatus.mockResolvedValue({ state: 'unavailable', hostUnsupported: true, message: 'Not on Windows yet.' })
  const result = await getManagedJourneyProviderReadiness(scope)
  expect(result.CLAUDE_CODE).toMatchObject({
    ready: false,
    state: 'unavailable',
    reason: 'Not on Windows yet.',
    actionLabel: 'See options',
  })
})

it('routes an observed Claude sign-in need to guided setup and keeps Codex availability separate', async () => {
  mocks.claudeStatus.mockResolvedValue({ state: 'disconnected' })
  const result = await getManagedJourneyProviderReadiness(scope)
  expect(result.CODEX.ready).toBe(true)
  expect(result.CLAUDE_CODE).toMatchObject({
    ready: false,
    state: 'sign_in',
    actionLabel: 'Sign in to Claude Code',
  })
  expect(result.CLAUDE_CODE.settingsHref).toContain('/settings/agent-setup?')
  expect(result.CLAUDE_CODE.settingsHref).toContain('provider=CLAUDE_CODE')
  expect(result.CLAUDE_CODE.settingsHref).toContain('returnTo=')
})

it('refuses stale or invalid Codex credential metadata without reading credential bytes', async () => {
  mocks.inspectCodex.mockResolvedValueOnce({ usableForDispatch: false, state: 'credential_missing' })
  const result = await getManagedJourneyProviderReadiness(scope)
  expect(result.CODEX.ready).toBe(false)
  expect(result.CODEX.state).toBe('sign_in')
  expect(result.CODEX.actionLabel).toBe('Sign in to Codex')
  expect(result.CODEX.reason).not.toContain('auth.json')
})
