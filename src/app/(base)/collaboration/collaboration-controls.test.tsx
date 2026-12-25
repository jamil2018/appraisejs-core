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
  decide: vi.fn(),
  match: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/actions/repository-collaboration/collaboration-actions', () => ({
  cancelCollaborationAction: mocks.cancel,
  connectCollaborationAction: vi.fn(),
  createCollaborationHandoffAction: mocks.handoff,
  decideCollaborationAction: mocks.decide,
  decideDivergentCollaborationProposalAction: vi.fn(),
  executeCollaborationAction: vi.fn(),
  issueCollaborationAuthorityReceiptAction: mocks.issueReceipt,
  prepareCollaborationAction: mocks.prepare,
  matchCollaborationEnvironmentsAction: mocks.match,
  recoverCollaborationAction: vi.fn(),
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

const review = {
  guidance: null,
  interrupted: false,
  items: [],
  environments: null,
  tests: [],
  commits: [],
  direction: null,
  proposedBy: null,
  decision: null,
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
    await user.type(screen.getByLabelText('Direction for the agent'), 'The threshold is $75.')
    await user.click(screen.getByRole('button', { name: 'Continue with agent' }))
    expect(await screen.findByText('one-time-token')).toBeInTheDocument()
    expect(screen.getByText(/does not wake or launch an agent/i)).toBeInTheDocument()
    expect(mocks.handoff).toHaveBeenCalledWith({
      targetProjectId: 'project-1',
      operationId: 'operation-1',
      direction: 'The threshold is $75.',
    })
  })

  it('shows both versions and applies one explicit choice per conflicting change', async () => {
    mocks.issueReceipt.mockResolvedValue({
      success: true,
      data: { token: 'a'.repeat(43), expiresAt: '2026-09-09T01:00:00.000Z', request: {} },
    })
    mocks.decide.mockResolvedValue({ success: true, data: {} })
    const user = userEvent.setup()
    const conflict = (key: string, yours: string, incoming: string) => ({
      recordKey: key,
      label: `test "${key}"`,
      changedBy: 'Changed on both sides',
      versions: [
        { version: 'Last shared', fields: [{ label: 'Steps', value: 'Threshold $50' }] },
        { version: 'Yours', fields: [{ label: 'Steps', value: yours }] },
        { version: 'Incoming', fields: [{ label: 'Steps', value: incoming }] },
      ],
    })
    const operation = {
      ...status.operations[0],
      state: 'WAITING_FOR_DECISION',
      preparedDigest: `sha256:${'a'.repeat(64)}`,
      reviewItems: [{ recordKey: 'one' }, { recordKey: 'two' }],
    }
    const exchange = {
      ...review,
      items: [conflict('one', 'Exactly $50', 'Threshold $75'), conflict('two', 'Mine', 'Theirs')],
    }
    render(<ChangesControls projectId="project-1" operation={operation as never} review={exchange as never} />)
    expect(screen.getByRole('cell', { name: 'Exactly $50' })).toBeVisible()
    expect(screen.getByRole('cell', { name: 'Threshold $75' })).toBeVisible()
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked()

    await user.click(screen.getByRole('checkbox', { name: 'I reviewed these changes.' }))
    await user.click(screen.getAllByRole('radio', { name: 'Keep yours' })[0]!)
    expect(screen.getByRole('button', { name: 'Apply choices' })).toBeDisabled()
    await user.click(screen.getAllByRole('radio', { name: 'Use incoming' })[1]!)

    const decisions = [
      { recordKey: 'one', decision: 'KEEP_LOCAL' },
      { recordKey: 'two', decision: 'USE_INCOMING' },
    ]
    await user.click(screen.getByText('Decide from the CLI instead'))
    await user.click(screen.getByRole('button', { name: 'Create CLI receipt for these choices' }))
    expect(await screen.findByTestId('authority-receipt-token')).toHaveTextContent('a'.repeat(43))
    expect(mocks.issueReceipt).toHaveBeenCalledWith(expect.objectContaining({ action: 'DECIDE', decisions }))
    await user.click(screen.getByRole('button', { name: 'Apply choices' }))
    expect(mocks.decide).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'operation-1', decisions }))
  })

  it('asks for environment matches before any decision', async () => {
    mocks.match.mockResolvedValue({ success: true, data: {} })
    const user = userEvent.setup()
    const environments = {
      shared: [{ portableId: 'environment-one', name: 'Staging' }],
      local: [{ id: 'local-one', name: 'My staging', baseUrl: 'http://127.0.0.1:4200', scopeVersion: 3 }],
    }
    const operation = { ...status.operations[0], state: 'READY', preparedDigest: 'digest', acceptedDigest: 'digest' }
    render(
      <ChangesControls
        projectId="project-1"
        operation={operation as never}
        review={{ ...review, environments } as never}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Apply received changes' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Staging'), 'local-one')
    await user.click(screen.getByRole('button', { name: 'Match and prepare receive again' }))
    expect(mocks.match).toHaveBeenCalledWith(
      expect.objectContaining({
        matches: [{ portableId: 'environment-one', localEnvironmentId: 'local-one', expectedScopeVersion: 3 }],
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
