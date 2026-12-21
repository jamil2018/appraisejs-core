// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { RunProgress } from '@/lib/test-run/run-progress'
import { RunCockpit } from './run-cockpit'

const snapshot = vi.hoisted(() => ({ progress: null as RunProgress | null }))
vi.mock('./use-run-progress', () => ({
  useRunProgress: () => ({ progress: snapshot.progress, unavailable: false, refresh: vi.fn() }),
}))

describe('RunCockpit', () => {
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

  it('counts only recorded results when cancellation leaves incomplete cases', () => {
    snapshot.progress = {
      name: 'Checkout',
      status: 'CANCELLED',
      result: 'CANCELLED',
      selected: null,
      cases: [
        { id: 'a', title: 'Payment', state: 'PASSED' },
        { id: 'b', title: 'Delivery', state: 'CANCELLED' },
        { id: 'c', title: 'Receipt', state: 'NO_RESULT' },
      ],
    }
    render(<RunCockpit runId="run-1" projectId="checkout" logsHref="#test-run-logs" />)
    expect(screen.getByText('1 of 3 tests finished')).toBeVisible()
    const bar = screen.getByRole('progressbar')
    expect(bar.children).toHaveLength(1)
    expect(parseFloat((bar.children[0] as HTMLElement).style.width)).toBeCloseTo(100 / 3)
    expect(screen.getByText(/no result/i)).toBeVisible()
    expect(screen.getByRole('progressbar', { name: 'Completed tests' })).toHaveAttribute('aria-valuenow', '1')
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
