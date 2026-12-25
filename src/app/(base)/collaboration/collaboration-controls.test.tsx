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
  allow: vi.fn(),
  execute: vi.fn(),
  resolve: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/actions/repository-collaboration/collaboration-actions', () => ({
  cancelCollaborationAction: mocks.cancel,
  connectCollaborationAction: vi.fn(),
  createCollaborationHandoffAction: mocks.handoff,
  decideCollaborationAction: mocks.decide,
  decideDivergentCollaborationProposalAction: vi.fn(),
  allowCollaborationPermissionsAction: mocks.allow,
  executeCollaborationAction: mocks.execute,
  resolveDivergentCollaborationAction: mocks.resolve,
  issueCollaborationAuthorityReceiptAction: mocks.issueReceipt,
  prepareCollaborationAction: mocks.prepare,
  matchCollaborationEnvironmentsAction: mocks.match,
  retryCollaborationRemoteCheckAction: mocks.retryRemote,
  updateCollaborationPolicyAction: vi.fn(),
}))

import { ChangesControls, RepositoryControls } from './collaboration-controls'
import { nextSyncStep, SyncHeader } from './sync-header'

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
  interrupted: null,
  unpushedCommit: null,
  commitMessage: null,
  missingPermissions: [],
  prepareAgain: false,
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
    render(<ChangesControls projectId="project-1" operation={operation as never} review={review as never} exact />)
    expect(screen.getByRole('heading', { name: 'Selected operation' })).toBeVisible()
    expect(screen.queryByText('Prepare manually')).not.toBeInTheDocument()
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

  it('publishes with the edited message and the permissions named on the button', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: {} })
    const user = userEvent.setup()
    const operation = {
      ...status.operations[0],
      intent: 'PUBLISH',
      state: 'READY',
      preparedDigest: 'digest',
      acceptedDigest: 'digest',
    }
    const ready = { ...review, commitMessage: 'Publish 1 change', missingPermissions: ['COMMIT', 'PUSH'] }
    render(<ChangesControls projectId="project-1" operation={operation as never} review={ready as never} />)
    expect(screen.getByText(/they stay on until you turn them off/)).toBeVisible()
    const message = screen.getByLabelText('Commit message')
    expect(message).toHaveValue('Publish 1 change')
    await user.clear(message)
    const publish = screen.getByRole('button', { name: 'Allow commit and push, then publish changes' })
    expect(publish).toBeDisabled()
    await user.type(message, 'Share the checkout tests')
    await user.click(publish)
    expect(mocks.execute).toHaveBeenCalledWith({
      targetProjectId: 'project-1',
      operationId: 'operation-1',
      expectedVersion: 1,
      preparedDigest: 'digest',
      allow: ['COMMIT', 'PUSH'],
      commitMessage: 'Share the checkout tests',
    })
  })

  it('resolves committed changes from explicit choices, after the permissions it needs', async () => {
    mocks.resolve.mockResolvedValue({ success: true, data: {} })
    const user = userEvent.setup()
    const operation = {
      ...status.operations[0],
      intent: 'RECONCILE',
      state: 'QUEUED',
      preparedDigest: 'digest',
      reviewItems: [{ recordKey: 'one' }],
      proposal: null,
    }
    const item = {
      recordKey: 'one',
      label: 'test "Free shipping"',
      changedBy: 'Changed on both sides',
      versions: [
        { version: 'Yours', fields: [{ label: 'Steps', value: 'Mine' }] },
        { version: 'Incoming', fields: [{ label: 'Steps', value: 'Theirs' }] },
      ],
    }
    const diverged = { ...review, items: [item] }
    const view = render(
      <ChangesControls
        projectId="project-1"
        operation={operation as never}
        review={{ ...diverged, missingPermissions: ['RESOLVE'] } as never}
      />,
    )
    expect(screen.getByRole('button', { name: 'Allow resolve' })).toBeEnabled()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    view.rerender(<ChangesControls projectId="project-1" operation={operation as never} review={diverged as never} />)
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed these changes.' }))
    expect(screen.getByRole('button', { name: 'Resolve and publish' })).toBeDisabled()
    await user.click(screen.getByRole('radio', { name: 'Keep yours' }))
    await user.click(screen.getByRole('button', { name: 'Resolve and publish' }))
    expect(mocks.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ decisions: [{ recordKey: 'one', decision: 'KEEP_LOCAL' }] }),
    )
  })
})

describe('Sync header', () => {
  const overview = {
    tracked: 'origin/main',
    trackedBranch: 'main',
    checkedOutBranch: 'main',
    relation: 'equal' as const,
    incoming: 0,
    outgoing: 3,
    overlapping: 0,
    unfinished: null,
    lastCheckedAt: new Date('2026-12-25T12:00:00.000Z'),
    lastCheckFailed: false,
    needsRepair: false,
  }
  const push = {
    operationId: 'operation-1',
    version: 4,
    preparedDigest: 'digest',
    commit: 'a'.repeat(40),
    changes: 3,
    missing: [],
  }

  it.each([
    ['publishes local changes', {}, null, 'Publish 3'],
    ['receives before publishing', { relation: 'behind' as const, incoming: 2 }, null, 'Receive 2'],
    [
      'opens a waiting conflict first',
      { relation: 'behind' as const, incoming: 2 },
      { intent: 'RECEIVE' as const, state: 'WAITING_FOR_DECISION' as const, decisionCount: 1 },
      'Resolve 1 conflict',
    ],
    [
      'is not held up by a blocked operation',
      {},
      { intent: 'RECEIVE' as const, state: 'BLOCKED' as const, decisionCount: 0 },
      'Publish 3',
    ],
    [
      'finishes a commit that was not pushed',
      { relation: 'ahead' as const, unfinished: push },
      null,
      'Finish publishing',
    ],
    [
      'combines first when a teammate pushed before that commit',
      { relation: 'diverged' as const, incoming: 1, unfinished: push },
      null,
      'Receive 1',
    ],
  ])('%s', (_name, change, operation, label) => {
    expect(nextSyncStep({ ...overview, ...change }, operation)).toMatchObject({ label })
  })

  it.each([
    ['another branch', { checkedOutBranch: 'feature' }, /Switch to main/],
    ['commits made with Git', { relation: 'ahead' as const }, /Push them with Git/],
    ['nothing to exchange', { outgoing: 0 }, /up to date/],
    ['a branch never checked', { relation: null, incoming: null }, /to compare your checkout/],
  ])('offers no main button for %s', (_name, change, note) => {
    render(<SyncHeader projectId="project-1" overview={{ ...overview, ...change }} operation={null} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByText(note)).toBeVisible()
  })
})
