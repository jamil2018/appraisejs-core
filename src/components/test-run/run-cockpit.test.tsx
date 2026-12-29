// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { RunProgress } from '@/lib/test-run/run-progress'
import { RunCockpit } from './run-cockpit'

const answer = vi.hoisted(() => vi.fn())
vi.mock('@/actions/test-run/run-permission-actions', () => ({ answerRunPermissionAction: answer }))
const snapshot = vi.hoisted(() => ({ progress: null as RunProgress | null }))
vi.mock('./use-run-progress', () => ({
  useRunProgress: () => ({ progress: snapshot.progress, unavailable: false, refresh: vi.fn() }),
}))

describe('RunCockpit', () => {
  it('asks about the exact change a paused test wants to send and passes on the answer', async () => {
    const check = { id: 'one', title: 'Fill the cart' }
    const requestId = '4f8f3a52-5c0e-4a52-9d0b-0c9ad7a3c1de'
    snapshot.progress = {
      name: 'Cart',
      status: 'RUNNING',
      result: 'PENDING',
      cases: [{ ...check, state: 'RUNNING' }],
      selected: { ...check, source: null, totalSteps: 0, steps: [] },
      permissionTest: check.title,
      permission: {
        state: 'WAITING',
        requestId,
        caseId: 'case',
        control: 'Add to cart',
        hardToUndo: true,
        method: 'POST',
        url: 'https://shop.test/api/items',
        body: '{"product":"apricot"}',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }
    answer.mockResolvedValue({ success: false, error: 'This request was already answered.' })
    render(<RunCockpit runId="run" projectId="store" logsHref="#test-run-logs" />)
    const card = screen.getByRole('group', { name: 'Allow this test to change data on shop.test?' })
    expect(card).toHaveTextContent('POST /api/items')
    expect(card).toHaveTextContent('It may be impossible to undo.')
    expect(card).toHaveTextContent('"product": "apricot"')
    expect(screen.getByText('Needs permission')).toBeVisible()
    await userEvent.click(within(card).getByRole('button', { name: 'Don’t allow' }))
    expect(answer).toHaveBeenCalledWith({ runId: 'run', requestId, answer: 'REFUSED' })
    expect(await within(card).findByRole('alert')).toHaveTextContent('already answered')
  })

  it('does not claim a live runner when termination is unverified', () => {
    const check = { id: 'one', title: 'Check totals' }
    snapshot.progress = {
      name: 'Cart',
      status: 'RUNNING',
      result: 'PENDING',
      cases: [{ ...check, state: 'RUNNING' }],
      selected: { ...check, source: null, totalSteps: 0, steps: [] },
    }
    render(<RunCockpit runId="run" projectId="store" logsHref="#test-run-logs" ownershipUnconfirmed />)
    expect(screen.getByText('Termination unverified')).toBeVisible()
    expect(screen.queryByText(/Running now|Waiting for the runner/)).toBeNull()
    expect(screen.getByText('No steps were recorded for this test.')).toBeVisible()
    expect(screen.getByRole('link', { name: 'View technical logs' })).toBeVisible()
  })

  it('distinguishes skipped steps from unavailable step evidence', () => {
    const checkout = { id: 'checkout', title: 'Guest checkout' }
    const base: RunProgress = {
      name: 'Checkout',
      status: 'COMPLETED',
      result: 'FAILED',
      cases: [{ ...checkout, state: 'NO_RESULT' }],
      selected: null,
    }
    snapshot.progress = { ...base, selected: { ...checkout, source: null, totalSteps: 0, steps: [] } }
    const element = <RunCockpit runId="run-1" projectId="checkout" logsHref="#test-run-logs" />
    const { rerender } = render(element)
    expect(screen.getByText('Step evidence is unavailable for this check.')).toBeVisible()
    snapshot.progress = {
      ...base,
      selected: {
        ...checkout,
        source: 'report',
        totalSteps: 1,
        steps: [{ index: 0, label: 'Submit order', state: 'SKIPPED' }],
      },
    }
    rerender(<RunCockpit runId="run-1" projectId="checkout" logsHref="#test-run-logs" />)
    expect(screen.getByText('The report marks every step as skipped.')).toBeVisible()
    expect(screen.queryByText('Step evidence is unavailable for this check.')).toBeNull()
  })

  it('shows the active step then the recorded failure and final progress', () => {
    const checkout = { id: 'checkout', title: 'Guest checkout' }
    snapshot.progress = {
      name: 'Checkout verification',
      status: 'RUNNING',
      result: 'PENDING',
      cases: [{ ...checkout, state: 'RUNNING', currentStep: 'Confirm order number' }],
      selected: {
        ...checkout,
        source: 'live',
        totalSteps: 2,
        steps: [
          { index: 0, label: 'Open checkout', state: 'PASSED' },
          { index: 1, label: 'Confirm order number', state: 'RUNNING' },
        ],
      },
    }
    const element = () => <RunCockpit runId="run-1" projectId="checkout" logsHref="#test-run-logs" />
    const { rerender } = render(element())
    expect(screen.getByRole('progressbar', { name: 'Completed tests' })).toHaveAttribute('aria-valuenow', '0')
    expect(screen.getByRole('region', { name: 'Active tests' })).toHaveTextContent('Confirm order number')
    const steps = screen.getByRole('region', { name: 'Test steps' })
    expect(steps).toHaveTextContent('1 of 2 steps reported')
    expect(screen.getByRole('progressbar', { name: 'Completed tests' }).firstElementChild).not.toHaveClass('bg-info')
    expect(within(steps).getByRole('progressbar').lastElementChild).not.toHaveClass('bg-info')
    expect(within(steps).getByText('Running')).toBeVisible()

    snapshot.progress = {
      name: 'Checkout verification',
      status: 'COMPLETED',
      result: 'FAILED',
      cases: [{ ...checkout, state: 'FAILED' }],
      selected: {
        ...checkout,
        source: 'report',
        totalSteps: 2,
        steps: [
          { index: 0, label: 'Open checkout', state: 'PASSED' },
          { index: 1, label: 'Confirm order number', state: 'FAILED', error: 'Order ID was missing.' },
        ],
      },
    }
    rerender(element())
    expect(screen.getByRole('progressbar', { name: 'Completed tests' })).toHaveAttribute('aria-valuenow', '1')
    expect(screen.queryByRole('region', { name: 'Active tests' })).not.toBeInTheDocument()
    expect(steps).toHaveTextContent('2 of 2 steps reported · Saved report')
    expect(within(steps).getByText('Order ID was missing.')).toBeVisible()
    expect(screen.getByRole('link', { name: 'View technical logs' })).toHaveAttribute('href', '#test-run-logs')
  })
})
