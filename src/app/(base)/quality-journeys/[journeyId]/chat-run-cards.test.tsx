// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { ChatRunActivityCard } from './chat-run-activity-card'
import { ChatRunPermissionCard } from './chat-run-permission-card'

vi.mock('@/components/test-run/use-run-progress', () => ({
  useRunProgress: () => ({ progress: null, unavailable: false, refresh: vi.fn() }),
}))

const projectId = 'checkout-project'
const journeyId = 'qjy_checkout'

describe('saved chat run cards', () => {
  it('shows where the tests run, what they do and which test changes data before consent', () => {
    const permissionCard = (autonomy: 'BALANCED' | 'FULL') => (
      <ChatRunPermissionCard
        autonomy={autonomy}
        projectId={projectId}
        journeyId={journeyId}
        permission={{
          id: 'qjec_checkout',
          status: 'REQUESTED',
          reason: 'Run the approved guest checkout checks.',
          scopeHash: 'sha256:reviewed-scope',
          grantedAt: null,
          expiresAt: null,
          usedAt: null,
          revokedAt: null,
          executionCycleId: null,
          stale: false,
          expired: false,
          target: 'Checkout project',
          environment: { name: 'Staging', baseUrl: 'https://checkout.example.test', browserEngine: 'CHROMIUM' },
          scenarios: [
            {
              preparedRuntimeCapsuleId: 'capsule-checkout',
              scenarioRevisionId: 'scenario-checkout',
              title: 'Guest buys one item',
              change: 'POST /orders',
            },
            {
              preparedRuntimeCapsuleId: 'capsule-confirmation',
              scenarioRevisionId: 'scenario-confirmation',
              title: 'Confirmation shows order number',
              change: undefined,
            },
          ],
          scope: {
            schemaVersion: 'appraise.quality-journey/v1',
            checkpoint: 'START_EXECUTION:staging:CHROMIUM',
            targetProjectId: projectId,
            targetFingerprint: 'checkout-target',
            environmentSnapshotHash: `sha256:${'a'.repeat(64)}`,
            preparedRuntimeCapsuleIds: ['capsule-checkout', 'capsule-confirmation'],
            actions: ['MATERIAL_OR_UNREVIEWED_EFFECT:browser.mouse.click@1', 'BROWSER_INTERACTION'],
            executionInputsHash: 'sha256:reviewed-inputs',
            resourceHashes: {},
          },
        }}
      />
    )
    const { rerender } = render(permissionCard('BALANCED'))

    const card = screen.getByRole('article', { name: 'Run permission' })
    expect(within(card).getByText('Staging')).toBeVisible()
    expect(within(card).getByText('https://checkout.example.test')).toBeVisible()
    expect(within(card).getByText('The tests can click controls.')).toBeVisible()
    expect(within(card).getByText('They also use: browser interaction.')).toBeVisible()
    const [buys, confirms] = within(card).getAllByRole('listitem')
    expect(buys).toHaveTextContent('Guest buys one item')
    expect(buys).toHaveTextContent('The run pauses and asks you before it sends POST /orders.')
    expect(buys).toHaveTextContent('It may be impossible to undo.')
    expect(confirms.textContent).toBe('Confirmation shows order number')
    expect(within(card).getByText('sha256:reviewed-scope')).not.toBeVisible()
    fireEvent.click(within(card).getByText('Details'))
    expect(within(card).getByText('Checkout project')).toBeVisible()
    expect(within(card).getByText('Chromium')).toBeVisible()
    expect(within(card).getByText('capsule-checkout, capsule-confirmation')).toBeVisible()
    expect(within(card).getByText('sha256:reviewed-scope')).toBeVisible()
    expect(within(card).getByRole('link', { name: 'Review run details' })).toHaveAttribute(
      'href',
      '/quality-journeys/qjy_checkout?project=checkout-project#execution',
    )
    rerender(permissionCard('FULL'))
    expect(within(card).getAllByRole('listitem')[0]).toHaveTextContent('It sends POST /orders without asking you.')
  })

  it.each([
    ['READY', 'Permission needed'],
    ['RUNNING', 'Checking pages'],
    ['PAUSED', 'Discovery stopped'],
    ['UNKNOWN', 'Discovery outcome unknown'],
  ])('shows %s discovery instead of a pending runner on a reserved retry', (retryDiscovery, label) => {
    render(
      <ChatRunActivityCard
        projectId={projectId}
        journeyId={journeyId}
        cycle={{
          id: 'retry',
          status: 'RESERVED',
          retryDiscovery,
          environmentId: 'staging',
          browserEngine: 'CHROMIUM',
          testRuns: [
            {
              testRunId: 'retry-test',
              runId: 'retry-process',
              status: 'QUEUED',
              bindingStatus: 'RESERVED',
              result: 'PENDING',
              scenarioRevisionId: 'scenario-checkout',
            },
          ],
          evidence: [],
        }}
      />,
    )
    const card = within(screen.getByRole('article', { name: 'Activity' }))
    expect(card.getByText(label)).toBeVisible()
    expect(card.queryByText(/the run is reserved|waiting for the runner/i)).toBeNull()
    expect(card.getByRole('link', { name: 'View test run' })).toBeVisible()
    expect(card.getByText('Queued')).toBeVisible()
  })

  it('shows the recorded attempt and warns when ownership is unknown', () => {
    render(
      <ChatRunActivityCard
        projectId={projectId}
        journeyId={journeyId}
        cycle={{
          id: 'cycle-checkout',
          status: 'RUNNING',
          environmentId: 'staging',
          browserEngine: 'CHROMIUM',
          testRuns: [
            {
              testRunId: 'run-checkout',
              runId: 'process-checkout',
              status: 'RUNNING',
              bindingStatus: 'RUNNING',
              result: 'PENDING',
              scenarioRevisionId: 'scenario-checkout',
              diagnostic: { code: 'OWNERSHIP_LOST', duplicateLaunchPrevented: true },
            },
          ],
          evidence: [],
        }}
      />,
    )

    const card = screen.getByRole('article', { name: 'Activity' })
    expect(within(card).queryByText('Running')).toBeNull()
    expect(within(card).getByText('Needs attention')).toBeVisible()
    expect(within(card).getAllByText('Termination unverified').length).toBeGreaterThan(0)
    expect(within(card).getByRole('alert')).toHaveTextContent('cannot confirm whether the original run is still active')
    expect(within(card).getByRole('link', { name: 'View test run' })).toHaveAttribute(
      'href',
      '/test-runs/run-checkout?project=checkout-project',
    )
  })
})
