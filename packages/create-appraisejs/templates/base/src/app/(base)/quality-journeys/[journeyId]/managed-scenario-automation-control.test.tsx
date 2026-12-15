// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ManagedScenarioAutomationControl } from './managed-scenario-automation-control'

const mocks = vi.hoisted(() => ({ issue: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../quality-journey-managed-scenario-automation-actions', () => ({
  requestQualityJourneyManagedScenarioCorrectionAction: mocks.issue,
}))

it('only queues a new design request on explicit retry and ignores repeated clicks', async () => {
  mocks.issue.mockResolvedValue({ success: true })
  render(
    <ManagedScenarioAutomationControl
      journeyId="journey"
      stateHash="state"
      enabled
      provider="CURSOR"
      role="TEST_SCENARIO_DESIGNER"
      correction={{
        interrupted: true,
        attemptId: 'original',
        failureHash: 'proof',
        detail: 'Grok Build stopped before Appraise received any scenarios.',
      }}
    />,
  )
  expect(screen.getByText(/Grok Build stopped/)).toBeVisible()
  expect(mocks.issue).not.toHaveBeenCalled()
  const button = screen.getByRole('button', { name: 'Retry design' })
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce())
  expect(mocks.issue).toHaveBeenCalledOnce()
  expect(mocks.issue).toHaveBeenCalledWith({
    journeyId: 'journey',
    expectedStateHash: 'state',
    attemptId: 'original',
    expectedFailureHash: 'proof',
  })
})
