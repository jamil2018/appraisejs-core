// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ManagedJourneyProviderReadiness } from '@/services/coordinator/app-managed-journey-readiness'
import type { ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  draft: vi.fn(),
  readiness: vi.fn(),
  cacheObservation: vi.fn(),
  notFound: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({ default: { qualityJourneyDraft: { findFirst: mocks.draft } } }))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.project }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  observeManagedJourneyProviderChoice: mocks.cacheObservation,
}))
vi.mock('@/services/coordinator/app-managed-journey-readiness', () => ({
  getManagedJourneyReadinessForProvider: mocks.readiness,
}))
vi.mock('@/services/coordinator/quality-journey-service', () => ({ getQualityJourney: vi.fn() }))
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }))
vi.mock('./refresh', () => ({ AgentSetupRefresh: () => <button>Check again</button> }))

import AgentSetupPage from './page'

const draftHref = '/quality-journeys/drafts/draft-1?project=project-1&from=chat'
const ready = (provider: ManagedWorkerProvider): ManagedJourneyProviderReadiness => ({
  provider,
  ready: true,
  state: 'ready',
  reason: null,
  actionLabel: null,
  settingsHref: '',
})
const blocked = (provider: ManagedWorkerProvider): ManagedJourneyProviderReadiness => ({
  provider,
  ready: false,
  state: 'unavailable',
  reason: `${provider} is not available for Journeys in this workspace.`,
  actionLabel: 'See options',
  settingsHref: '',
})

function setReadiness(values: Partial<Record<ManagedWorkerProvider, ManagedJourneyProviderReadiness>>) {
  mocks.readiness.mockImplementation((_: unknown, provider: ManagedWorkerProvider) =>
    Promise.resolve(values[provider] ?? blocked(provider)),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-1' })
  mocks.draft.mockImplementation(async ({ where }) =>
    where.id === 'draft-1' && where.targetProjectId === 'project-1' ? { id: 'draft-1' } : null,
  )
  setReadiness({ CODEX: ready('CODEX'), CLAUDE_CODE: ready('CLAUDE_CODE'), CURSOR: ready('CURSOR') })
})

it('returns to the exact scoped draft only when the selected Journey provider is ready', async () => {
  render(
    await AgentSetupPage({
      searchParams: Promise.resolve({ project: 'project-1', provider: 'CLAUDE_CODE', returnTo: draftHref }),
    }),
  )
  expect(screen.getByRole('link', { name: 'Continue your brief' })).toHaveAttribute('href', draftHref)
  expect(screen.getByRole('link', { name: 'Return to your brief' })).toHaveAttribute('href', draftHref)
  expect(mocks.readiness).toHaveBeenCalledWith({ targetProjectId: 'project-1', returnTo: draftHref }, 'CLAUDE_CODE')
  expect(mocks.cacheObservation).toHaveBeenCalledWith('CLAUDE_CODE', {
    ready: true,
    state: 'ready',
    reason: null,
    actionLabel: null,
  })
})

it('does not mistake a connected lookup status for managed Journey readiness', async () => {
  setReadiness({
    CODEX: ready('CODEX'),
    CURSOR: blocked('CURSOR'),
    CLAUDE_CODE: {
      ...blocked('CLAUDE_CODE'),
      state: 'sign_in',
      reason: 'Claude Code needs your sign-in.',
      connectionStatus: { state: 'connected' },
    },
  })
  render(
    await AgentSetupPage({
      searchParams: Promise.resolve({ project: 'project-1', provider: 'CLAUDE_CODE', returnTo: draftHref }),
    }),
  )
  expect(screen.getByRole('link', { name: 'Manage Claude Code in Integrations' })).toHaveAttribute(
    'href',
    `/collaboration/ai-providers?${new URLSearchParams({ provider: 'claude-code', project: 'project-1', returnTo: draftHref })}`,
  )
  expect(screen.queryByRole('link', { name: 'Continue your brief' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Use Codex for this brief' })).toHaveAttribute(
    'href',
    `${draftHref}&assistant=CODEX`,
  )
})

it('links to the canonical Grok Build connection and shows other ready providers for a saved brief', async () => {
  setReadiness({
    CODEX: ready('CODEX'),
    CLAUDE_CODE: blocked('CLAUDE_CODE'),
    CURSOR: {
      ...blocked('CURSOR'),
      state: 'sign_in',
      reason: 'Grok Build needs your sign-in.',
      connectionStatus: { state: 'disconnected' },
    },
  })
  render(
    await AgentSetupPage({
      searchParams: Promise.resolve({ project: 'project-1', provider: 'CURSOR', returnTo: draftHref }),
    }),
  )
  expect(screen.getByRole('link', { name: 'Manage Grok Build in Integrations' })).toHaveAttribute(
    'href',
    `/collaboration/ai-providers?${new URLSearchParams({ provider: 'cursor', project: 'project-1', returnTo: draftHref })}`,
  )
  expect(screen.getByRole('link', { name: 'Use Codex for this brief' })).toHaveAttribute(
    'href',
    `${draftHref}&assistant=CODEX`,
  )
})

it('does not send a blocked Codex user to the unrelated diagnostic as a cure', async () => {
  setReadiness({ CODEX: blocked('CODEX'), CLAUDE_CODE: ready('CLAUDE_CODE'), CURSOR: blocked('CURSOR') })
  render(
    await AgentSetupPage({
      searchParams: Promise.resolve({ project: 'project-1', provider: 'CODEX', returnTo: draftHref }),
    }),
  )
  expect(screen.queryByRole('link', { name: 'Continue your brief' })).not.toBeInTheDocument()
  expect(screen.getByText(/cannot be enabled from this page/)).toBeInTheDocument()
  expect(screen.queryByText(/diagnostic|MCP|APPRAISE_|server owner/i)).not.toBeInTheDocument()
})

it('refuses a cross-project return and keeps a safe project-scoped path', async () => {
  setReadiness({ CODEX: blocked('CODEX'), CLAUDE_CODE: blocked('CLAUDE_CODE'), CURSOR: blocked('CURSOR') })
  render(
    await AgentSetupPage({
      searchParams: Promise.resolve({
        project: 'project-1',
        provider: 'CODEX',
        returnTo: '/quality-journeys/drafts/draft-2?project=other-project',
      }),
    }),
  )
  expect(screen.getAllByRole('link', { name: 'Return to your brief' })[0]).toHaveAttribute(
    'href',
    '/quality-journeys/new?project=project-1',
  )
})

it.each([
  [draftHref, draftHref],
  [draftHref + '&project=other-project', '/quality-journeys/new?project=project-1'],
  [[draftHref, draftHref], '/quality-journeys/new?project=project-1'],
  ['/quality-journeys/drafts/foreign-draft?project=project-1', '/quality-journeys/new?project=project-1'],
  ['/quality-journeys/drafts/../draft-1?project=project-1', '/quality-journeys/new?project=project-1'],
])('only returns to an exact owned draft for %s', async (returnTo, expected) => {
  render(await AgentSetupPage({ searchParams: Promise.resolve({ project: 'project-1', provider: 'CODEX', returnTo }) }))
  expect(screen.getByRole('link', { name: 'Continue your brief' })).toHaveAttribute('href', expected)
})

it('names the verified chat destination when returning from assistant setup', async () => {
  const returnTo = '/conversations/new?project=project-1'
  render(await AgentSetupPage({ searchParams: Promise.resolve({ project: 'project-1', provider: 'CODEX', returnTo }) }))
  expect(screen.getByRole('link', { name: 'Return to chat' })).toHaveAttribute('href', returnTo)
  expect(screen.getByRole('link', { name: 'Continue chat' })).toHaveAttribute('href', returnTo)
})
