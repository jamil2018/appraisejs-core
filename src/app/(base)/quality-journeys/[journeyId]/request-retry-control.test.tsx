// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ retry: vi.fn(), refresh: vi.fn(), observation: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('./journey-status-observation', () => ({ useJourneyStatusObservationContext: mocks.observation }))
vi.mock('../quality-journey-request-retry-actions', () => ({ retryJourneyRequest: mocks.retry }))
import { RequestRetryControl } from './request-retry-control'

const failed = { id: 'attempt', startedAt: 'first', needsRecovery: true, providerRetryHash: 'failure' }
const observe = (activity: object) =>
  mocks.observation.mockReturnValue({
    snapshot: { lifecycle: { status: 'ACTIVE', stateHash: 'state' }, activity: { ...failed, ...activity } },
  })
beforeEach(() => mocks.retry.mockReset())

it('sends the refused request once per failure, and again if ChatGPT refuses it again', async () => {
  observe({})
  mocks.retry.mockResolvedValue({ success: true })
  const { rerender } = render(<RequestRetryControl journeyId="journey" />)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
  expect(mocks.retry).toHaveBeenCalledWith({
    journeyId: 'journey',
    expectedStateHash: 'state',
    attemptId: 'attempt',
    failureHash: 'failure',
  })
  expect(screen.getByRole('button', { name: 'Trying again…' })).toBeDisabled()
  observe({ startedAt: 'second' })
  rerender(<RequestRetryControl journeyId="journey" />)
  expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
})

it('offers nothing while the outcome is unknown, and says why a retry was not accepted', async () => {
  observe({ providerRetryHash: undefined })
  const { rerender } = render(<RequestRetryControl journeyId="journey" />)
  expect(screen.queryByRole('button')).toBeNull()
  observe({})
  mocks.retry.mockResolvedValue({ success: false, error: 'The Journey changed.' })
  rerender(<RequestRetryControl journeyId="journey" />)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('The Journey changed.')).toBeVisible()
  // The reason can show a moment before the button is ready again.
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeEnabled()
})
