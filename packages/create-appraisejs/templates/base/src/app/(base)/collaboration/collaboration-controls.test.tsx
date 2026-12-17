// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  prepare: vi.fn(),
  handoff: vi.fn(),
  cancel: vi.fn(),
  issueReceipt: vi.fn(),
  retryRemote: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/actions/repository-collaboration/collaboration-actions', () => ({
  cancelCollaborationAction: mocks.cancel,
  connectCollaborationAction: vi.fn(),
  createCollaborationHandoffAction: mocks.handoff,
  decideCollaborationAction: vi.fn(),
  executeCollaborationAction: vi.fn(),
  issueCollaborationAuthorityReceiptAction: mocks.issueReceipt,
  prepareCollaborationAction: mocks.prepare,
  recoverCollaborationFilesystemAction: vi.fn(),
  retryCollaborationRemoteCheckAction: mocks.retryRemote,
  updateCollaborationPolicyAction: vi.fn(),
}))

import { ChangesControls, RepositoryControls } from './collaboration-controls'

const status = {
  id: 'binding-1',
  portableProjectId: 'portable-project',
  remoteName: 'origin',
  trackedBranch: 'appraise-0.5',
  enabled: true,
  policyVersion: 1,
  connectionState: 'OFFLINE',
  connection: {
    mode: 'INTERACTIVE_HANDOFF',
    workerAvailable: false,
    nativeWakeSupported: false,
    observedCapabilities: [],
    workers: [],
  },
  lastObservedAt: null,
  lastRemoteCheckAt: null,
  remoteAuthRepairRequired: true,
  remoteCheckError: 'Repository authentication needs repair before automatic checks can resume.',
  grants: [{ permission: 'PREPARE', enabled: true }],
  notifications: [{ id: 'notice-1', kind: 'remote-failure', message: 'Repair credentials.', actionable: true }],
  operations: [
    {
      id: 'operation-1',
      intent: 'RECEIVE',
      trigger: 'test',
      state: 'WAITING_FOR_AGENT',
      version: 1,
      idempotencyKey: 'operation-1',
      sourceRevision: null,
      targetRevision: null,
      preparedDigest: 'digest',
      acceptedDigest: null,
      blocker: null,
      receiptHash: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      completedAt: null,
      decisions: [],
      changeCount: 0,
      decisionCount: 0,
      reviewItems: [{ recordKey: 'module:module-1' }],
    },
  ],
}

describe('CollaborationControls', () => {
  it('shows the durable authentication repair state and offers an explicit retry', async () => {
    mocks.retryRemote.mockResolvedValue({ success: true, data: { id: 'binding-1' } })
    const user = userEvent.setup()
    render(<RepositoryControls projectId="project-1" status={status as never} />)
    expect(screen.getByText(/authentication needs repair/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Retry remote check after repairing credentials/i }))
    expect(mocks.retryRemote).toHaveBeenCalledWith({ targetProjectId: 'project-1' })
  })

  it('shows honest offline handoff status and exposes one prepared token without claiming native wake', async () => {
    mocks.handoff.mockResolvedValue({
      success: true,
      data: {
        token: 'one-time-token',
        bootstrap: 'Appraise collaboration handoff token: one-time-token',
        expiresAt: '2026-09-09T01:00:00.000Z',
      },
    })
    const user = userEvent.setup()
    const operation = { ...status.operations[0], state: 'QUEUED', intent: 'RECONCILE', proposal: null } as const
    render(<ChangesControls projectId="project-1" operation={operation as never} exact />)
    expect(screen.getByRole('heading', { name: 'Selected operation' })).toBeVisible()
    expect(screen.queryByText(/Prepare synchronization/i)).not.toBeInTheDocument()
    await user.click(screen.getByText('Operation recovery and agent handoff'))
    await user.click(screen.getByRole('button', { name: 'Continue with agent' }))
    expect(await screen.findByText('one-time-token')).toBeInTheDocument()
    expect(screen.getByText(/does not wake or launch an agent/i)).toBeInTheDocument()
    expect(mocks.handoff).toHaveBeenCalledWith({ targetProjectId: 'project-1', operationId: 'operation-1' })
  })

  it('issues and visibly exposes an exact decision receipt for explicit CLI copy', async () => {
    mocks.issueReceipt.mockResolvedValue({
      success: true,
      data: {
        token: 'a'.repeat(43),
        expiresAt: '2026-09-09T01:00:00.000Z',
        request: { target: 'project-1', operationId: 'operation-1', decisions: [{ recordKey: 'module:module-1' }] },
      },
    })
    const user = userEvent.setup()
    const decisionStatus = {
      ...status,
      operations: [
        {
          ...status.operations[0],
          state: 'WAITING_FOR_DECISION',
          preparedDigest: `sha256:${'a'.repeat(64)}`,
          reviewItems: [{ recordKey: 'module:module-1', disposition: 'CONFLICT' }],
        },
      ],
    }
    render(<ChangesControls projectId="project-1" operation={decisionStatus.operations[0] as never} exact />)
    await user.click(screen.getByRole('button', { name: /Create CLI receipt: keep local/i }))
    expect(await screen.findByTestId('authority-receipt-token')).toHaveTextContent('a'.repeat(43))
    expect(screen.getByRole('button', { name: 'Copy receipt' })).toBeInTheDocument()
    expect(mocks.issueReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DECIDE',
        operationId: 'operation-1',
        decisions: [{ recordKey: 'module:module-1', decision: 'KEEP_LOCAL' }],
      }),
    )
  })
  it('allocates fresh preparation keys across reloads and refreshes blocked history', async () => {
    const user = userEvent.setup()
    mocks.prepare.mockResolvedValue({ success: false, error: 'Missing snapshot' })
    mocks.refresh.mockClear()
    for (const name of ['Prepare publication', 'Prepare publication', 'Prepare receive']) {
      const view = render(<ChangesControls operation={null} projectId="project-1" />)
      await user.click(screen.getByRole('button', { name }))
      expect(await screen.findByText('Missing snapshot')).toBeVisible()
      view.unmount()
    }
    const keys = mocks.prepare.mock.calls.map(([input]) => input.idempotencyKey)
    expect(new Set(keys).size).toBe(3)
    expect(mocks.refresh).toHaveBeenCalledTimes(3)
  })
})
