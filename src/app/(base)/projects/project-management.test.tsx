// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { AgentPreflightReceiptSummary } from '@/lib/agent-preflight/contracts'

import { createFirstTestAction } from '@/actions/first-test/first-test-actions'

import ProjectManagement from './project-management'

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/actions/first-test/first-test-actions', () => ({ createFirstTestAction: vi.fn() }))
vi.mock('@/actions/target-project/target-project-actions', () => ({
  deleteTargetProjectAction: vi.fn(),
  registerTargetProjectAction: vi.fn(),
  renameTargetProjectAction: vi.fn(),
  selectTargetProjectAction: vi.fn(),
}))

const receipt: AgentPreflightReceiptSummary = {
  id: 'receipt-1',
  coordinatorId: 'codex-task',
  status: 'blocked',
  ready: false,
  snapshotHash: 'sha256:receipt',
  targetProjectId: 'target-1',
  observedAt: new Date('2026-07-18T03:01:00.000Z'),
  mcpSurfaceVersion: '2026-07-18.unified-agent-preflight',
  mcpServerStartedAt: new Date('2026-07-18T03:00:00.000Z'),
  preflight: {
    schemaVersion: 'appraise.agent-preflight/v1',
    status: 'blocked',
    ready: false,
    layers: {
      applicationAndIdentity: { status: 'ready', checks: [{ id: 'application', status: 'ok' }] },
      activeMcpTransport: {
        status: 'ready',
        message: 'The request reached Appraise.',
        serverStartedAt: '2026-07-18T03:00:00.000Z',
        mcpSurfaceVersion: '2026-07-18.unified-agent-preflight',
      },
      contractCompatibility: {
        status: 'stale',
        expected: { mcpSurfaceVersion: 'current', mcpContractHash: 'sha256:' + 'a'.repeat(64) },
        observed: { mcpSurfaceVersion: 'previous' },
        message: 'Reconnect to use the current contract.',
        reconnect: { required: true },
      },
      currentTaskCapabilities: {
        status: 'blocked',
        tools: { status: 'blocked', missing: ['quality_journey_read'] },
        resources: { status: 'blocked', missing: ['appraise://agent-guide'] },
        message: 'The task snapshot is stale.',
      },
      targetProjectBinding: {
        status: 'ready',
        expectedCanonicalPath: '/targets/notes',
        matchedScope: 'target',
        message: 'The target is registered.',
      },
    },
  },
}

describe('ProjectManagement registration', () => {
  it('leads a new user from connecting a provider to registering a project', () => {
    vi.useFakeTimers()
    try {
      const view = render(<ProjectManagement projects={[]} providers={{ connected: [], checking: true }} />)
      expect(screen.getByRole('link', { name: 'Connect a provider' })).toHaveAttribute(
        'href',
        '/collaboration/ai-providers',
      )
      vi.advanceTimersByTime(2_000)
      expect(router.refresh).toHaveBeenCalledOnce()

      view.rerender(<ProjectManagement projects={[]} providers={{ connected: ['Grok Build'], checking: true }} />)
      expect(screen.getByRole('heading', { name: 'AI provider connected' })).toBeVisible()
      expect(screen.getByText('You can use Grok Build for your Journeys.')).toBeVisible()
      vi.advanceTimersByTime(10_000)
      expect(router.refresh).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers a first test before any project and explains a refused address', async () => {
    const user = userEvent.setup()
    vi.mocked(createFirstTestAction).mockResolvedValue({
      success: false,
      error: 'example.com answered with error 404.',
    })
    render(<ProjectManagement projects={[]} />)
    await user.click(screen.getByText('Or test one page without AI'))
    await user.type(screen.getByRole('textbox', { name: 'Web address' }), 'example.com')
    await user.click(screen.getByRole('button', { name: 'Create and run test' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('error 404')
    expect(screen.getByRole('textbox', { name: 'Web address' })).toHaveValue('example.com')

    await user.click(screen.getByRole('button', { name: 'Register project' }))
    expect(await screen.findByRole('dialog', { name: 'Register project' })).toBeInTheDocument()
  })
})

describe('ProjectManagement agent readiness', () => {
  it('shows the durable four-layer receipt and exact missing capabilities', () => {
    render(
      <ProjectManagement
        highlightedPreflightId="receipt-1"
        projects={[
          {
            id: 'target-1',
            kind: 'LOCAL_WORKSPACE',
            displayName: 'Notes',
            description: null,
            canonicalIdentity: 'path:/targets/notes',
            canonicalPath: '/targets/notes',
            normalizedRemoteOrigin: null,
            lastDetectedAt: new Date('2026-07-18T02:00:00.000Z'),
            preflight: receipt,
          },
        ]}
      />,
    )

    expect(screen.queryByRole('dialog', { name: 'Register project' })).not.toBeInTheDocument()
    expect(screen.getByText('MCP contract compatibility')).toBeVisible()
    expect(screen.getByText('Stale')).toBeVisible()
    expect(screen.getByRole('dialog', { name: 'Agent preflight receipt' })).toBeInTheDocument()
    expect(screen.getByText('Application and identity')).toBeInTheDocument()
    expect(screen.getByText('Active MCP transport')).toBeInTheDocument()
    expect(screen.getByText('Current task capabilities')).toBeInTheDocument()
    expect(screen.getByText('Target project binding')).toBeInTheDocument()
    expect(screen.getByText(/quality_journey_read/)).toBeInTheDocument()
    expect(screen.getByText(/appraise:\/\/agent-guide/)).toBeInTheDocument()
  })
})
