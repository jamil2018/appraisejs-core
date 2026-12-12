// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./scenario-flow-canvas', () => ({
  ScenarioFlowCanvas: ({ items, onSelect }: { items: Array<{ title: string }>; onSelect: (index: number) => void }) =>
    items.map(({ title }, index) => (
      <button key={title} onClick={() => onSelect(index)}>
        {index + 1}. {title}
      </button>
    )),
}))
vi.mock('@xyflow/react', () => ({
  Background: () => null,
  Controls: () => null,
  ReactFlow: ({ children }: { children: ReactNode }) => <div data-testid="flow">{children}</div>,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
const actions = vi.hoisted(() => ({
  comment: vi.fn(() => ({ success: true })),
  decide: vi.fn(() => ({ success: true })),
  dispose: vi.fn(() => ({ success: true })),
  revision: vi.fn(() => ({ success: true })),
}))
vi.mock('../quality-journey-actions', () => ({
  commentQualityJourneyScenarioPortfolioAction: actions.comment,
  decideQualityJourneyScenariosAction: actions.decide,
  disposeQualityJourneyScenarioCommentAction: actions.dispose,
  requestQualityJourneyScenarioRevisionAction: actions.revision,
}))
import { ScenarioPortfolioReview } from './scenario-portfolio-review'

describe('ScenarioPortfolioReview', () => {
  it('round-trips canonical scenario details and explicit graph semantics into a read-only React Flow', () => {
    render(
      <ScenarioPortfolioReview
        journeyId="journey-1"
        stage="SCENARIO_REVIEW"
        stateHash="sha256:state"
        portfolio={{
          artifactId: 'portfolio-1',
          artifactRevisionId: 'portfolio-r1',
          contentHash: 'sha256:aaa',
          behavioralIntentHash: 'sha256:bbb',
          enrichmentHash: 'sha256:ccc',
          layoutHash: 'sha256:ddd',
          coverageRationale: 'Checkout coverage includes the ordinary and alternate payment paths.',
          graphJson: JSON.stringify({
            edges: [
              {
                sourceScenarioRevisionId: 'scenario-r1',
                targetScenarioRevisionId: 'scenario-r2',
                relation: 'precedes',
              },
            ],
            sharedSetup: [
              { setupId: 'setup-1', label: 'Signed-in shopper', scenarioRevisionIds: ['scenario-r1', 'scenario-r2'] },
            ],
          }),
          reviewHash: 'sha256:eee',
          comments: [],
          scenarios: [
            {
              stableScenarioId: 'scenario-1',
              scenarioRevisionId: 'scenario-r1',
              behavioralIntentJson: JSON.stringify({
                title: 'Checkout',
                requirementIds: ['REQ-1'],
                steps: [
                  { stepId: 'step-1', action: 'Open checkout', expected: 'Checkout form appears' },
                  { stepId: 'step-2', action: 'Place order', expected: 'Order is accepted' },
                ],
              }),
              enrichmentJson: JSON.stringify({ observationIds: ['obs-1'] }),
              layoutJson: JSON.stringify({ x: 10, y: 20 }),
              decisions: [],
            },
            {
              stableScenarioId: 'scenario-2',
              scenarioRevisionId: 'scenario-r2',
              behavioralIntentJson: JSON.stringify({ title: 'Payment confirmation' }),
              enrichmentJson: '{}',
              layoutJson: JSON.stringify({ x: 40, y: 20 }),
              decisions: [],
            },
          ],
        }}
      />,
    )
    expect(screen.queryByTestId('scenario-readonly-flow')).not.toBeInTheDocument()
    const dependencyDetails = screen.getByText('Scenario dependencies and shared setup').closest('details')!
    dependencyDetails.open = true
    fireEvent(dependencyDetails, new Event('toggle'))
    expect(screen.getByTestId('scenario-readonly-flow')).toBeInTheDocument()
    expect(screen.getByTestId('flow')).toBeInTheDocument()
    expect(screen.getAllByText('Checkout').length).toBeGreaterThanOrEqual(2)
    fireEvent.click(screen.getByRole('button', { name: 'Technical details' }))
    expect(screen.getByText('Requirements: REQ-1')).toBeInTheDocument()
    expect(screen.getByText(/Coverage rationale:/)).toBeInTheDocument()
    expect(screen.getByText('Signed-in shopper')).toBeInTheDocument()
    const graph = screen.getByRole('region', { name: /Visual scenario dependency graph/ })
    graph.focus()
    expect(graph).toHaveFocus()
    expect(screen.getByLabelText('Linear scenario dependency view')).toHaveTextContent('Checkout')
    expect(screen.getByLabelText('Linear scenario dependency view')).toHaveTextContent('Payment confirmation')
    expect(screen.getByLabelText('Linear scenario dependency view')).toHaveTextContent('precedes')
    expect(screen.getByRole('region', { name: 'Checkout steps' })).toHaveTextContent('Checkout form appears')
    fireEvent.click(screen.getByRole('button', { name: 'Flow' }))
    fireEvent.click(screen.getByRole('button', { name: '2. Place order' }))
    const stepInspector = screen.getByRole('region', { name: 'Step inspector' })
    expect(within(stepInspector).getByText('Step 2')).toBeInTheDocument()
    expect(within(stepInspector).getByRole('heading', { name: 'Place order' })).toBeInTheDocument()
    expect(screen.getByText('Expected outcome · Order is accepted')).toBeInTheDocument()
    expect(screen.getByText(/Executable operations, parameters, and values are assigned/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Detailed' }))
    expect(screen.queryByRole('region', { name: 'Detailed operation graph' })).not.toBeInTheDocument()
    expect(screen.getByText(/Executable operations, parameters, and values are assigned/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Semantic' }))
    const restoredStepInspector = screen.getByRole('region', { name: 'Step inspector' })
    expect(within(restoredStepInspector).getByText('Step 2')).toBeInTheDocument()
    expect(within(restoredStepInspector).getByRole('heading', { name: 'Place order' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all step details' }))
    expect(within(restoredStepInspector).getByText('Step 1')).toBeInTheDocument()
    expect(within(restoredStepInspector).getByRole('heading', { name: 'Open checkout' })).toBeInTheDocument()
    expect(within(restoredStepInspector).getByText('Step 2')).toBeInTheDocument()
    expect(within(restoredStepInspector).getByRole('heading', { name: 'Place order' })).toBeInTheDocument()
  })
  it('uses exact server actions for review decisions and focused comments', async () => {
    const review = (
      <ScenarioPortfolioReview
        journeyId="journey-1"
        stage="SCENARIO_REVIEW"
        stateHash="sha256:state"
        portfolio={{
          artifactId: 'portfolio-1',
          artifactRevisionId: 'portfolio-r1',
          contentHash: 'sha256:aaa',
          behavioralIntentHash: 'sha256:bbb',
          enrichmentHash: 'sha256:ccc',
          layoutHash: 'sha256:ddd',
          coverageRationale: 'Coverage.',
          graphJson: JSON.stringify({ edges: [], sharedSetup: [] }),
          reviewHash: 'sha256:eee',
          comments: [
            { id: 'comment-1', scenarioRevisionId: null, comment: 'Existing', blocking: true, disposition: 'OPEN' },
          ],
          scenarios: [
            {
              stableScenarioId: 'scenario-1',
              scenarioRevisionId: 'scenario-r1',
              behavioralIntentJson: JSON.stringify({
                title: 'Checkout',
                narrative: 'Narrative',
                requirementIds: ['REQ-1'],
                expectedSignals: ['Signal'],
                steps: [{ action: 'Act' }],
              }),
              enrichmentJson: JSON.stringify({
                observationIds: ['obs-1'],
                resourceAssumptionIds: ['resource-1'],
                feasibilityNotes: ['Feasible'],
              }),
              layoutJson: JSON.stringify({ x: 10, y: 20, sequence: 0 }),
              decisions: [],
            },
          ],
        }}
      />
    )
    const serverPage = document.createElement('div')
    serverPage.innerHTML = renderToString(review)
    expect(within(serverPage).getByRole('button', { name: 'Approve pending scenarios' })).toBeDisabled()
    render(review)
    fireEvent.click(screen.getByRole('button', { name: 'Approve exact scenario' }))
    await waitFor(() => expect(actions.decide).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Review feedback'), { target: { value: 'Needs revision.' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject with feedback' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Reject with feedback' }))
    await waitFor(() => expect(actions.decide).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve pending scenarios' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Approve pending scenarios' }))
    await waitFor(() => expect(actions.decide).toHaveBeenCalledTimes(3))
    expect(actions.decide).toHaveBeenLastCalledWith(
      expect.objectContaining({ approvedScenarioRevisionIds: ['scenario-r1'], rejectedScenarioRevisionIds: [] }),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Request changes' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    await waitFor(() =>
      expect(actions.revision).toHaveBeenCalledWith(expect.objectContaining({ feedback: 'Needs revision.' })),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dispose' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Dispose' }))
    await waitFor(() =>
      expect(actions.dispose).toHaveBeenCalledWith(expect.objectContaining({ commentId: 'comment-1' })),
    )
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'A focused review comment.' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add comment' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    await waitFor(() => expect(actions.comment).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(actions.decide).toHaveBeenCalledTimes(3)
      expect(actions.comment).toHaveBeenCalledTimes(1)
    })
  })

  it('targets only pending scenarios in a mixed carried-and-pending review', async () => {
    render(
      <ScenarioPortfolioReview
        journeyId="journey-1"
        stage="SCENARIO_REVIEW"
        stateHash="sha256:state"
        portfolio={{
          artifactId: 'portfolio-1',
          artifactRevisionId: 'portfolio-r1',
          contentHash: 'sha256:aaa',
          behavioralIntentHash: 'sha256:bbb',
          enrichmentHash: 'sha256:ccc',
          layoutHash: 'sha256:ddd',
          coverageRationale: 'Coverage.',
          graphJson: JSON.stringify({ edges: [], sharedSetup: [] }),
          reviewHash: 'sha256:eee',
          comments: [],
          scenarios: [
            {
              stableScenarioId: 'scenario-1',
              scenarioRevisionId: 'scenario-r1',
              behavioralIntentJson: JSON.stringify({ title: 'Carried scenario' }),
              enrichmentJson: '{}',
              layoutJson: JSON.stringify({ sequence: 0 }),
              decisions: [{ decision: 'APPROVED' }],
            },
            {
              stableScenarioId: 'scenario-2',
              scenarioRevisionId: 'scenario-r2',
              behavioralIntentJson: JSON.stringify({ title: 'Pending scenario' }),
              enrichmentJson: '{}',
              layoutJson: JSON.stringify({ sequence: 1 }),
              decisions: [],
            },
          ],
        }}
      />,
    )

    expect(screen.getByText('1 scenario is pending. Existing durable decisions are preserved.')).toBeInTheDocument()
    const next = screen.getByRole('button', { name: 'Next scenario' })
    expect(screen.getByText('Scenario 1 of 2')).toBeInTheDocument()
    fireEvent.keyDown(next, { key: 'ArrowRight' })
    expect(screen.getByText('Scenario 2 of 2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Previous scenario' }))
    expect(screen.getByText('Scenario 1 of 2')).toBeInTheDocument()
    fireEvent.click(next)
    expect(screen.getByText('Scenario 2 of 2')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Approve exact scenario' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Approve pending scenarios' }))
    await waitFor(() =>
      expect(actions.decide).toHaveBeenLastCalledWith(
        expect.objectContaining({ approvedScenarioRevisionIds: ['scenario-r2'], rejectedScenarioRevisionIds: [] }),
      ),
    )
  })
})
