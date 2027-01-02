// @vitest-environment jsdom

import { ScenarioCoverage, ScenarioProof } from './scenario-coverage'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
const freshness = vi.hoisted(() => vi.fn(() => ({ newerVersionAvailable: false })))
vi.mock('./journey-status-observation', () => ({ useJourneyStatusFreshness: freshness }))
const actions = vi.hoisted(() => ({
  check: vi.fn(
    async (): Promise<{
      issue: string | null
      limitations?: string[]
      controls: { role: string; name: string; region: string; enabled: boolean }[]
    }> => ({
      issue: 'PARTIAL',
      limitations: ['image', 'data'],
      controls: [{ role: 'searchbox', name: 'Search', region: 'header', enabled: true }],
    }),
  ),
  comment: vi.fn<(input: { idempotencyKey: string }) => { success: boolean }>(() => ({ success: true })),
  decide: vi.fn(() => ({ success: true })),
  dispose: vi.fn(() => ({ success: true })),
  revision: vi.fn(() => ({ success: true })),
}))
vi.mock('../quality-journey-actions', () => ({
  checkScenarioPagesAction: actions.check,
  commentQualityJourneyScenarioPortfolioAction: actions.comment,
  decideQualityJourneyScenariosAction: actions.decide,
  disposeQualityJourneyScenarioCommentAction: actions.dispose,
  requestQualityJourneyScenarioRevisionAction: actions.revision,
}))
import { ScenarioPortfolioReview } from './scenario-portfolio-review'

describe('ScenarioPortfolioReview', () => {
  afterEach(() => {
    freshness.mockReset()
  })

  it('uses only linked goals and flagged actions when a saved rationale is full of internal references', async () => {
    const rationale = 'Covers req-store-1 with ACTIVE access (app-scout-0000) and frozen locator IDs.'
    render(
      <ScenarioPortfolioReview
        journeyId="journey-1"
        stage="SCENARIO_REVIEW"
        stateHash="state"
        coverageScope={{
          requirements: [
            {
              requirementId: 'req-store-1',
              statement: 'From Shop path /, search for items and check that the results match.',
            },
            { requirementId: 'req-store-2', statement: 'Place an order.' },
          ],
          excluded: ['Searches with no results.'],
        }}
        portfolio={{
          artifactId: 'plan',
          artifactRevisionId: 'rev',
          contentHash: 'hash',
          behavioralIntentHash: 'intent',
          enrichmentHash: 'enrichment',
          layoutHash: 'layout',
          graphJson: '{}',
          comments: [],
          reviewHash: 'review',
          coverageRationale: rationale,
          scenarios: [
            {
              stableScenarioId: 's1',
              scenarioRevisionId: 'r1',
              layoutJson: '{}',
              decisions: [],
              enrichmentJson: '{}',
              behavioralIntentJson: JSON.stringify({
                title: 'Search',
                requirementIds: ['req-store-1'],
                steps: [
                  { stepId: 's1', action: 'Open shop', expected: 'Home page loads' },
                  {
                    stepId: 's2',
                    action: 'Enter a search term in Shop search entry on /',
                    expected: 'Needs clarification: no frozen locator ID',
                  },
                  {
                    stepId: 's3',
                    action: 'Run the search',
                    expected: 'Needs clarification: no observed submit control',
                  },
                ],
              }),
            },
          ],
        }}
      />,
    )
    const summary = screen.getByRole('region', { name: 'Test coverage' })
    expect(summary).toHaveTextContent('From the Shop home page, search for items and check that the results match.')
    expect(summary).toHaveTextContent('Steps to confirm')
    expect(summary).toHaveTextContent('Enter a search term on the home page')
    expect(summary).toHaveTextContent('Appraise couldn’t confirm which parts of the page')
    expect(summary).toHaveTextContent('Run the search')
    expect(summary).not.toHaveTextContent(/req-store|app-scout|locator ID|Place an order|Open shop/)
    fireEvent.click(within(summary).getByText('Not covered (1)'))
    expect(within(summary).getByText('Searches with no results.')).toBeVisible()
    expect(screen.getByText(rationale)).not.toBeVisible()
    fireEvent.click(screen.getByText(rationale).closest('details')!.querySelector('summary')!)
    expect(screen.getByText(rationale)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Approve pending scenarios' })).toBeDisabled()
    expect(screen.queryByText('Press Enter')).not.toBeInTheDocument()
    actions.check.mockResolvedValueOnce({ issue: 'NETWORK', controls: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Check the page' }))
    expect(await screen.findByText(/finish loading the approved page/)).toBeVisible()
    await waitFor(() => expect(screen.getByRole('button', { name: 'In the header' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'In the header' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText(/Some images didn’t load/)).toBeVisible()
    expect(screen.getByText(/couldn’t load some of its data/)).toBeVisible()
    expect(actions.revision).not.toHaveBeenCalled()
    expect(await screen.findByText(/I found a search field in the header/)).toBeVisible()
    expect(actions.check).toHaveBeenCalledWith({
      journeyId: 'journey-1',
      expectedStateHash: 'state',
      expectedReviewHash: 'review',
    })
    await waitFor(() => expect(screen.getByRole('button', { name: /Press Enter/ })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /Press Enter/ }))
    await waitFor(() =>
      expect(actions.revision).toHaveBeenCalledWith(
        expect.objectContaining({
          portfolioRevisionId: 'rev',
          expectedReviewHash: 'review',
          feedback: expect.stringMatching(/In the header[\s\S]*Press Enter/),
        }),
      ),
    )
    expect(actions.decide).not.toHaveBeenCalled()
    actions.revision.mockClear()
  })

  it('shows evidence and per-step operation details only for the pinned verification', () => {
    const hash = 'sha256:' + 'a'.repeat(64)
    const pin = {
      kind: 'verified-design/v1',
      claimRevisionId: 'claim',
      verificationId: 'verified',
      observationId: 'obs',
      mappingHash: hash,
      evidenceHash: hash,
      operations: [['browser.forms.fill']],
    }
    render(
      <ScenarioPortfolioReview
        journeyId="journey"
        stateHash="state"
        stage="SCENARIO_REVIEW"
        portfolio={{
          artifactId: 'portfolio',
          artifactRevisionId: 'r1',
          contentHash: hash,
          behavioralIntentHash: hash,
          enrichmentHash: hash,
          layoutHash: hash,
          coverageRationale:
            'Check that shoppers can search for items.\nStill unclear — What happens when there are no results?\nNot covered — Sorting by price.',
          graphJson: '{}',
          reviewHash: hash,
          comments: [],
          scenarios: [
            {
              stableScenarioId: 'search',
              scenarioRevisionId: 'v1',
              behavioralIntentJson: JSON.stringify({
                title: 'Type in search',
                steps: [{ stepId: 'step', action: 'Type plum', expected: 'The field contains plum' }],
              }),
              enrichmentJson: JSON.stringify({ feasibilityNotes: [JSON.stringify(pin)] }),
              layoutJson: '{}',
              decisions: [],
            },
          ],
        }}
        design={{
          version: 1,
          status: 'READY',
          observations: [
            {
              id: 'obs',
              route: '/explore',
              capturedAt: '2026-12-01T10:00:00.000Z',
              complete: true,
              tree: [{ name: 'Search', role: 'searchbox', region: 'header', enabled: true }],
            },
          ],
          checks: ['superseded', 'verified'].map(id => ({
            id,
            claimRevisionId: 'claim',
            observationIds: ['obs'],
            status: 'VERIFIED',
            reused: false,
            probeId: 'field',
            subject: 'Header search',
            signal: id === 'verified' ? 'Field accepted text' : 'Earlier check',
          })),
          routes: [],
          environments: [],
          requirements: [],
          probes: [],
          questions: [],
          checkpoints: [],
        }}
      />,
    )
    const table = screen.getByRole('region', { name: 'Type in search steps' })
    expect(table).toHaveTextContent('The field contains plum')
    expect(table).not.toHaveTextContent(/browser.forms|sha256/)
    fireEvent.click(screen.getByText('Scenario details'))
    expect(screen.getByText(/Field accepted text/)).toBeVisible()
    expect(screen.queryByText(/Earlier check/)).toBeNull()
    const coverage = screen.getByRole('region', { name: 'Test coverage' })
    expect(within(coverage).getByText('Check that shoppers can search for items.')).toBeVisible()
    expect(within(coverage).getByText('What happens when there are no results?')).toBeVisible()
    expect(within(coverage).getByText('Sorting by price.')).not.toBeVisible()
    expect(screen.getByRole('button', { name: 'Approve pending scenarios' })).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Resolve scenario questions' })).toHaveTextContent(
      'What happens when there are no results?',
    )
    fireEvent.click(screen.getByText(/View observation/))
    expect(screen.getByText('Search')).toBeVisible()
    expect(screen.getByText('Step 1 · browser.forms.fill')).toBeVisible()
  })

  it('round-trips canonical scenario details and explicit graph semantics into a read-only React Flow', async () => {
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
    const dependencyDetails = screen.getByText('Details').closest('details')!
    dependencyDetails.open = true
    fireEvent(dependencyDetails, new Event('toggle'))
    expect(screen.getByTestId('scenario-readonly-flow')).toBeInTheDocument()
    expect(await screen.findByTestId('flow')).toBeInTheDocument()
    expect(screen.getAllByText('Checkout').length).toBeGreaterThanOrEqual(2)
    fireEvent.click(screen.getByText('Scenario details'))
    expect(screen.getByText('Requirements: REQ-1')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Test coverage' })).toHaveTextContent(
      'Checkout coverage includes the ordinary and alternate payment paths.',
    )
    expect(screen.getByText('Signed-in shopper')).toBeInTheDocument()
    const graph = screen.getByRole('region', { name: /Visual scenario dependency graph/ })
    graph.focus()
    expect(graph).toHaveFocus()
    expect(screen.getByLabelText('Linear scenario dependency view')).toHaveTextContent('Checkout')
    expect(screen.getByLabelText('Linear scenario dependency view')).toHaveTextContent('Payment confirmation')
    expect(screen.getByLabelText('Linear scenario dependency view')).toHaveTextContent('precedes')
    expect(screen.getByRole('region', { name: 'Checkout steps' })).toHaveTextContent('Checkout form appears')
    const diagram = screen.getByText('Step diagram').closest('details')!
    diagram.open = true
    fireEvent(diagram, new Event('toggle'))
    fireEvent.click(await screen.findByRole('button', { name: '2. Place order' }))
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
          coverageRationale: 'Coverage.\nNot covered — Discounts.',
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
                repositoryTestData: { mode: 'live', referencePath: '/archive' },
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
    expect(screen.getByText('/archive')).toBeVisible()
    // With one scenario left, the main button already covers it.
    expect(screen.queryByRole('button', { name: 'Approve this scenario' })).toBeNull()
    expect(screen.getByText('Blocking: Existing (open)')).toBeVisible()
    fireEvent.click(screen.getByText('Ask for changes'))
    fireEvent.change(screen.getByLabelText('Review feedback'), { target: { value: 'Needs revision.' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject pending scenarios' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Reject pending scenarios' }))
    await waitFor(() => expect(actions.decide).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve pending scenarios' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Approve pending scenarios' }))
    await waitFor(() => expect(actions.decide).toHaveBeenCalledTimes(2))
    expect(actions.decide).toHaveBeenLastCalledWith(
      expect.objectContaining({ approvedScenarioRevisionIds: ['scenario-r1'], rejectedScenarioRevisionIds: [] }),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Request changes' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    await waitFor(() =>
      expect(actions.revision).toHaveBeenCalledWith(expect.objectContaining({ feedback: 'Needs revision.' })),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }))
    await waitFor(() =>
      expect(actions.dispose).toHaveBeenCalledWith(expect.objectContaining({ commentId: 'comment-1' })),
    )
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'A focused review comment.' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comment on this scenario' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Comment on this scenario' }))
    await waitFor(() => expect(actions.comment).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(actions.decide).toHaveBeenCalledTimes(2)
      expect(actions.comment).toHaveBeenCalledTimes(1)
    })
    expect(actions.comment.mock.calls[0][0]).toHaveProperty('scenarioRevisionId', 'scenario-r1')
    const focusedKey = actions.comment.mock.calls[0][0].idempotencyKey
    expect(focusedKey).toMatch(/^[A-Za-z0-9._:-]{1,200}$/)
    const note = 'Check “Help” · café / FAQ? '.repeat(12).trim()
    const post = async (count: number) => {
      fireEvent.change(screen.getByLabelText('Comment'), { target: { value: note } })
      const button = screen.getByRole('button', { name: 'Comment on all scenarios' })
      await waitFor(() => expect(button).toBeEnabled())
      fireEvent.click(button)
      await waitFor(() => expect(actions.comment).toHaveBeenCalledTimes(count))
      return actions.comment.mock.calls[count - 1][0].idempotencyKey
    }
    actions.comment.mockReturnValueOnce({ success: false })
    const portfolioKey = await post(2)
    expect(portfolioKey).toMatch(/^[A-Za-z0-9._:-]{1,200}$/)
    expect(portfolioKey).not.toEqual(focusedKey)
    expect(actions.comment.mock.calls[1][0]).not.toHaveProperty('scenarioRevisionId')
    expect(actions.comment).toHaveBeenLastCalledWith(expect.objectContaining({ comment: note, blocking: false }))
    expect(await post(3)).toBe(portfolioKey)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Blocking comment' }))
    expect(await post(4)).not.toBe(portfolioKey)
  })

  it.each([false, true])('keeps mixed review decisions in sync with the newer version notice (%s)', async newer => {
    freshness.mockReturnValue({ newerVersionAvailable: newer })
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

    expect(screen.getByText('1 scenario needs your approval.')).toBeInTheDocument()
    const next = screen.getByRole('button', { name: 'Next scenario' })
    expect(screen.getByText('Scenario 1 of 2')).toBeInTheDocument()
    fireEvent.keyDown(next, { key: 'ArrowRight' })
    expect(screen.getByText('Scenario 2 of 2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Previous scenario' }))
    expect(screen.getByText('Scenario 1 of 2')).toBeInTheDocument()
    fireEvent.click(next)
    expect(screen.getByText('Scenario 2 of 2')).toBeInTheDocument()
    if (newer) {
      fireEvent.change(screen.getByLabelText('Review feedback'), {
        target: { value: 'Please revise the cart example.' },
      })
      for (const name of ['Approve pending scenarios', 'Reject pending scenarios', 'Request changes'])
        expect(screen.getByRole('button', { name })).toBeDisabled()
      return
    }
    fireEvent.click(screen.getByRole('button', { name: 'Approve pending scenarios' }))
    await waitFor(() =>
      expect(actions.decide).toHaveBeenLastCalledWith(
        expect.objectContaining({ approvedScenarioRevisionIds: ['scenario-r2'], rejectedScenarioRevisionIds: [] }),
      ),
    )
  })
})

it('names the scenarios that change data and lets one of several be approved alone', async () => {
  const hash = 'sha256:' + 'a'.repeat(64)
  const pin = (id: string) =>
    JSON.stringify({
      kind: 'verified-design/v1',
      claimRevisionId: id,
      verificationId: id,
      observationId: 'obs',
      mappingHash: hash,
      evidenceHash: hash,
      operations: [['browser.mouse.click']],
    })
  actions.decide.mockClear()
  render(
    <ScenarioPortfolioReview
      journeyId="journey"
      stateHash="state"
      stage="SCENARIO_REVIEW"
      autonomy="BALANCED"
      portfolio={{
        artifactId: 'portfolio',
        artifactRevisionId: 'r1',
        contentHash: hash,
        behavioralIntentHash: hash,
        enrichmentHash: hash,
        layoutHash: hash,
        coverageRationale: 'Coverage.',
        graphJson: '{}',
        reviewHash: hash,
        comments: [],
        scenarios: ['Read the cart', 'Place the order'].map((title, sequence) => ({
          stableScenarioId: title,
          scenarioRevisionId: 'v' + sequence,
          behavioralIntentJson: JSON.stringify({ title, narrative: title }),
          enrichmentJson: JSON.stringify({ feasibilityNotes: [pin('check-' + sequence)] }),
          layoutJson: JSON.stringify({ sequence }),
          decisions: [],
        })),
      }}
      design={{
        version: 1,
        status: 'READY',
        observations: [],
        checks: [undefined, 'POST /orders'].map((asksBefore, index) => ({
          id: 'check-' + index,
          claimRevisionId: 'check-' + index,
          observationIds: ['obs'],
          status: 'VERIFIED',
          reused: false,
          probeId: 'field',
          subject: 'Cart',
          signal: 'Shown',
          asksBefore,
        })),
        routes: [],
        environments: [],
        requirements: [],
        probes: [],
        questions: [],
        checkpoints: [],
      }}
    />,
  )
  // The second scenario is not on screen, so its change is named beside the button that approves both.
  const controls = within(screen.getByRole('region', { name: 'Scenario review controls' }))
  expect(controls.getByText('2 scenarios need your approval.')).toBeVisible()
  expect(controls.getByText('Place the order (POST /orders)')).toBeVisible()
  expect(screen.queryByText(/The run pauses/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Next scenario' }))
  expect(screen.getByText(/The run pauses and asks you before it sends POST \/orders\./)).toBeVisible()
  fireEvent.click(controls.getByRole('button', { name: 'Approve this scenario' }))
  await waitFor(() =>
    expect(actions.decide).toHaveBeenCalledWith(
      expect.objectContaining({ approvedScenarioRevisionIds: ['v1'], rejectedScenarioRevisionIds: [] }),
    ),
  )
})

it('explains how each outcome is checked and highlights missing proof', () => {
  const scenario = {
    title: 'Apply coupon',
    requirementIds: ['discount'],
    steps: [
      { id: 'enter', action: 'Apply SAVE10' },
      { id: 'total', action: 'Read total', expected: '18.00' },
    ],
    coverageChecks: [
      { criterionIndex: 0, actionStepIndex: 0, assertionStepIndex: 1, wouldFailIf: 'the total stays at 20.00' },
    ],
  }
  const scope = {
    requirements: [{ requirementId: 'discount', statement: 'Apply a valid coupon.' }],
    criteria: ['The total reflects the discount.'],
    excluded: [],
  }
  const { rerender } = render(<ScenarioProof scenarios={[scenario]} scope={scope} />)
  expect(screen.getByText('The total reflects the discount.')).toBeVisible()
  expect(screen.getByText(/Apply SAVE10 → 18.00/)).toBeVisible()
  expect(screen.getByText('Would fail if the total stays at 20.00')).toBeVisible()
  const missing = { ...scope, gaps: ['Expired coupons are untested.'] }
  rerender(
    <>
      <ScenarioCoverage rationale="Check coupons." scenarios={[scenario]} scope={missing} />
      <ScenarioProof scenarios={[scenario]} scope={missing} />
    </>,
  )
  expect(screen.getByText('Expired coupons are untested.')).toBeVisible()
  expect(screen.queryByText('How the scenarios verify the requirements')).toBeNull()
})

it('blocks approval of unavailable placement and binds the displayed module and suite to the decision', async () => {
  const portfolio = {
    artifactId: 'p',
    artifactRevisionId: 'r',
    contentHash: 'h',
    behavioralIntentHash: 'intent',
    enrichmentHash: 'content',
    layoutHash: 'layout',
    graphJson: '{}',
    coverageRationale: 'Coverage.',
    comments: [],
    reviewHash: 'review',
    scenarios: [
      {
        stableScenarioId: 's',
        scenarioRevisionId: 'r1',
        behavioralIntentJson: JSON.stringify({ title: 'Cart', narrative: 'Open cart' }),
        enrichmentJson: '{}',
        layoutJson: '{}',
        decisions: [],
      },
    ],
  }
  const props = { journeyId: 'journey', stage: 'SCENARIO_REVIEW', stateHash: 'state', portfolio }
  const { rerender } = render(<ScenarioPortfolioReview {...props} placement={null} />)
  const approve = screen.getByRole('button', { name: 'Approve pending scenarios' })
  expect(approve).toBeDisabled()
  const group = {
    moduleId: 'shop',
    module: 'Web / Shop',
    name: 'Orders',
    suite: 'Orders',
    titles: ['Cart'],
    scenarioRevisionIds: ['r1'],
  }
  const plan = { hash: 'reviewed module and suite', groups: [group], remaining: undefined, conflict: null }
  rerender(
    <ScenarioPortfolioReview
      {...props}
      placement={{ ...plan, conflict: { links: [{ name: 'Orders', href: '/authoring?project=shop&suite=orders' }] } }}
    />,
  )
  expect(approve).toBeDisabled()
  expect(screen.getByRole('link', { name: 'Open Orders in workspace' })).toBeVisible()
  rerender(<ScenarioPortfolioReview {...props} placement={plan} />)
  expect(screen.getByRole('region', { name: 'Proposed test placement' })).toHaveTextContent('Web / Shop / Orders')
  actions.decide.mockResolvedValueOnce({ success: true })
  fireEvent.click(approve)
  await waitFor(() =>
    expect(actions.decide).toHaveBeenCalledWith(
      expect.objectContaining({ placementHash: plan.hash, approvedScenarioRevisionIds: ['r1'] }),
    ),
  )
})
