// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../quality-journey-execution-actions', () => ({ qualityJourneyExecutionAction: mocks.action }))
import { JourneyExecutionStatus } from './journey-execution-status'
import { JourneyExecutionStartForm, JourneyRunObservationControls } from './journey-execution-controls'
afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  mocks.action.mockResolvedValue({ success: true })
})
it('starts an approved rerun with the explicitly selected environment', async () => {
  const user = userEvent.setup()
  render(
    <JourneyExecutionStartForm
      journeyId="journey"
      stateHash="hash"
      capsuleIds={[]}
      proposalId="proposal"
      environments={[
        { id: 'env1', name: 'First' },
        { id: 'env2', name: 'Second' },
      ]}
    />,
  )
  await user.click(screen.getByRole('combobox', { name: 'Execution environment' }))
  await user.click(await screen.findByRole('option', { name: 'Second' }))
  await user.click(screen.getByRole('button', { name: 'Start approved rerun' }))
  await waitFor(() =>
    expect(mocks.action).toHaveBeenCalledWith(
      'rerun',
      expect.objectContaining({ environmentId: 'env2', proposalId: 'proposal', expectedStateHash: 'hash' }),
    ),
  )
  expect(mocks.action.mock.calls[0][1]).not.toHaveProperty('preparedRuntimeCapsuleIds')
})
it('shows execution errors instead of claiming a run started', async () => {
  mocks.action.mockResolvedValue({ success: false, error: 'Approved materialization changed.' })
  render(
    <JourneyExecutionStartForm
      journeyId="journey"
      stateHash="hash"
      capsuleIds={['b', 'a']}
      environments={[{ id: 'env', name: 'Test' }]}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Run tests' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Approved materialization changed.'))
  expect(mocks.action).toHaveBeenCalledWith('start', expect.objectContaining({ preparedRuntimeCapsuleIds: ['a', 'b'] }))
})

it('waits for a deliberate discovery decision on a queued retry and never restarts on render', async () => {
  const props = {
    journeyId: 'journey',
    stateHash: 'current',
    cycle: { id: 'second', status: 'RESERVED', retryDiscovery: 'READY' },
  }
  const { rerender } = render(<JourneyRunObservationControls {...props} />)
  rerender(<JourneyRunObservationControls {...props} />)
  expect(mocks.action).not.toHaveBeenCalled()
  const allow = screen.getByRole('button', { name: 'Allow discovery and run retry' })
  await userEvent.click(allow)
  expect(mocks.action).toHaveBeenCalledWith(
    'rediscover',
    expect.objectContaining({ cycleId: 'second', expectedStateHash: 'current', journeyId: 'journey' }),
  )
  rerender(<JourneyRunObservationControls {...props} cycle={{ ...props.cycle, retryDiscovery: 'RUNNING' }} />)
  expect(screen.queryByRole('button', { name: 'Allow discovery and run retry' })).toBeNull()
  expect(mocks.action).toHaveBeenCalledTimes(1)
})

it.each(['PAUSED', 'UNKNOWN'])(
  'explains %s discovery before a retry without requesting another launch',
  retryDiscovery => {
    render(
      <JourneyRunObservationControls
        journeyId="journey"
        stateHash="hash"
        cycle={{ id: 'retry', status: 'RESERVED', retryDiscovery }}
      />,
    )
    const status = screen.getByRole('status')
    if (retryDiscovery === 'PAUSED') {
      expect(status).toHaveTextContent('Discovery stopped before the tests started.')
      expect(status).toHaveTextContent('Cancel run')
    } else {
      expect(status).toHaveTextContent('Appraise cannot confirm whether discovery finished.')
      expect(status).not.toHaveTextContent('Discovery stopped')
    }
    expect(screen.getByRole('button', { name: 'Cancel run' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Allow discovery and run retry' })).toBeNull()
    expect(mocks.action).not.toHaveBeenCalled()
  },
)

it.each([
  [undefined, 'Reserved'],
  ['READY', 'Permission needed'],
  ['RUNNING', 'Checking pages'],
  ['PAUSED', 'Discovery stopped'],
  ['UNKNOWN', 'Discovery outcome unknown'],
] as const)('shows the %s retry state in the full execution panel', (retryDiscovery, badge) => {
  render(
    <JourneyExecutionStatus
      journeyId="journey"
      targetProjectId="project"
      stateHash="state"
      stage="EXECUTION"
      environments={[]}
      capsuleIds={[]}
      execution={{
        consents: [],
        proposals: [],
        cycles: [
          {
            id: 'retry',
            status: 'RESERVED',
            retryDiscovery,
            testRuns: [],
            environmentId: 'local',
            browserEngine: 'CHROMIUM',
            evidence: [],
          },
        ],
      }}
    />,
  )
  expect(screen.getByText(badge)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Cancel run' })).toBeEnabled()
  expect(mocks.action).not.toHaveBeenCalled()
})
