// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ action: vi.fn() }))
vi.mock('../quality-journey-investigation-actions', () => ({ investigationAction: mocks.action }))

import { InvestigatorPanel } from './investigator-panel'

afterEach(() => {
  vi.clearAllMocks()
})

it('starts the eligible report once and displays its independent reassessment', async () => {
  mocks.action.mockResolvedValueOnce({ status: 'ready', auto: true }).mockResolvedValueOnce({
    status: 'complete',
    verdict: 'TARGET_DEFECT',
    observations: [
      { probe: 'exact', outcome: 'empty' },
      { probe: 'word', outcome: 'found' },
    ],
    investigator: 'The public search returns no match for the full title.',
    triager: 'The failure is consistent with the independent checks.',
    model: 'GPT-6.1 Sol',
  })
  render(<InvestigatorPanel journeyId="journey" reportId="report" active />)
  await screen.findByText('Application defect supported')
  expect(mocks.action).toHaveBeenNthCalledWith(1, { journeyId: 'journey', reportId: 'report', mode: 'read' })
  expect(mocks.action).toHaveBeenNthCalledWith(2, { journeyId: 'journey', reportId: 'report', mode: 'start' })
  expect(mocks.action).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('list', { name: 'Investigation checks' })).toHaveTextContent('1. exactempty')
  expect(screen.getByText(/Investigates the inconclusive check/)).toBeVisible()
})

it('offers a scoped retry only when the saved failure allows one', async () => {
  mocks.action
    .mockResolvedValueOnce({ status: 'failed', message: 'Search check was interrupted.', retryable: true })
    .mockResolvedValueOnce({ status: 'running' })
  render(<InvestigatorPanel journeyId="journey" reportId="report" active />)
  fireEvent.click(await screen.findByRole('button', { name: 'Retry investigation' }))
  await waitFor(() =>
    expect(mocks.action).toHaveBeenCalledWith({ journeyId: 'journey', reportId: 'report', mode: 'retry' }),
  )
})

it('keeps a closed Journey read only', async () => {
  mocks.action.mockResolvedValueOnce({ status: 'ready', auto: true })
  render(<InvestigatorPanel journeyId="journey" reportId="report" active={false} />)
  await screen.findByText('This Journey closed before an investigation began.')
  expect(screen.queryByRole('button', { name: 'Investigate failure' })).toBeNull()
  expect(mocks.action).toHaveBeenCalledTimes(1)
})

it('shows the scenario selected for an investigation and its recorded experiments', async () => {
  mocks.action
    .mockResolvedValueOnce({
      status: 'ready',
      scenarioId: 'case-a',
      scenarios: [
        { id: 'case-a', title: 'Open an article' },
        { id: 'case-b', title: 'Sign in' },
      ],
    })
    .mockResolvedValueOnce({
      status: 'complete',
      scenarioId: 'case-b',
      scenarios: [
        { id: 'case-a', title: 'Open an article' },
        { id: 'case-b', title: 'Sign in' },
      ],
      verdict: 'ENVIRONMENT',
      experiments: [{ tool: 'inspect', purpose: 'Check the current sign-in form', route: '/login' }],
      observations: [{ probe: 'current form', outcome: 'observed', detail: 'The form is visible.' }],
      citations: [1],
      learning: 'The sign-in form is available without a session.',
      triager: 'The target is reachable but the provider was unavailable.',
    })
  render(<InvestigatorPanel journeyId="journey" reportId="report" active />)
  fireEvent.change(await screen.findByRole('combobox', { name: 'Inconclusive scenario' }), {
    target: { value: 'case-b' },
  })
  await screen.findByText('Environment issue supported')
  expect(mocks.action).toHaveBeenNthCalledWith(2, {
    journeyId: 'journey',
    reportId: 'report',
    scenarioId: 'case-b',
    mode: 'read',
  })
  expect(screen.getByText(/Check the current sign-in form/)).toBeVisible()
  expect(screen.getByText('The form is visible.')).toBeVisible()
  expect(screen.getByText('Based on checks 1')).toBeVisible()
  expect(screen.getByText('The sign-in form is available without a session.')).toBeVisible()
})

it('offers a fresh general investigation for an earlier completed assessment', async () => {
  mocks.action.mockResolvedValueOnce({
    status: 'complete',
    scenarioId: 'case-a',
    verdict: 'INCONCLUSIVE',
    canInvestigate: true,
  })
  mocks.action.mockResolvedValueOnce({ status: 'running', scenarioId: 'case-a' })
  render(<InvestigatorPanel journeyId="journey" reportId="report" active />)
  fireEvent.click(await screen.findByRole('button', { name: 'Investigate again' }))
  await waitFor(() =>
    expect(mocks.action).toHaveBeenNthCalledWith(2, {
      journeyId: 'journey',
      reportId: 'report',
      scenarioId: 'case-a',
      mode: 'start',
    }),
  )
})

it('links learned behaviors to the supporting checks and explains why the agent stopped', async () => {
  mocks.action.mockResolvedValueOnce({
    status: 'complete',
    verdict: 'INCONCLUSIVE',
    stopReason: 'budget',
    rounds: 4,
    observations: [{ probe: 'Inspect state', outcome: 'observed', detail: 'Control disabled' }],
    behaviors: [{ statement: 'The control is disabled before confirmation.', confidence: 'HIGH', citations: [1] }],
  })
  render(<InvestigatorPanel journeyId="journey" reportId="report" active={false} />)
  expect(await screen.findByText(/Investigation budget reached/)).toBeVisible()
  expect(screen.getByRole('list', { name: 'Observed behaviors' })).toHaveTextContent(
    'The control is disabled before confirmation.',
  )
  expect(screen.getByRole('link', { name: 'View check 1' })).toHaveAttribute('href', '#investigation-check-1')
  expect(document.getElementById('investigation-check-1')).toHaveTextContent('Control disabled')
})
