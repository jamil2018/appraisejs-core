// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import type { ConversationJourneyEvidenceRun as Run } from '@/services/conversation/conversation-journey-evidence'
import { JourneyResultsReport } from './journey-results-report'

const scope = { journeyId: 'journey', projectId: 'project' }
const passed: Run = {
  executionCycleId: 'cycle',
  testRunId: 'first',
  runId: 'runtime',
  status: 'COMPLETED',
  result: 'PASSED',
  title: 'Search by title',
  outcome: 'PASSED',
  reason: null,
  evidenceReceiptId: 'receipt',
  receiptHash: 'hash',
  reportId: 'report',
  reportHref: '/report',
  steps: [
    {
      id: 'first-step',
      label: 'THEN Find a title',
      status: 'PASSED',
      errorMessage: null,
      durationMs: 1200,
      reportHref: '/first-step',
    },
  ],
}

it('filters tests while keeping the full run breakdown and failure evidence in reach', async () => {
  const user = userEvent.setup()
  const failed: Run = {
    ...passed,
    testRunId: 'failed',
    outcome: 'FAILED',
    result: 'FAILED',
    title: 'Empty search',
    steps: [
      {
        ...passed.steps[0],
        label: 'THEN Check the empty state',
        status: 'FAILED',
        durationMs: 20,
        errorMessage: 'Missing message',
        reportHref: '/failure',
        screenshotHref: '/screenshot',
      },
      { ...passed.steps[0], id: 'skipped', label: 'THEN Try another search', status: 'SKIPPED', durationMs: 0 },
    ],
  }
  const unverified: Run = {
    ...passed,
    testRunId: 'unknown',
    title: 'Search suggestions',
    outcome: 'UNVERIFIED',
    reason: 'EVIDENCE_INVALID',
    steps: [{ ...passed.steps[0], label: 'Do not count this', durationMs: 99999 }],
  }
  render(
    <JourneyResultsReport
      runs={[passed, failed, unverified]}
      scope={scope}
      risks={['Search suggestions are unconfirmed.']}
      recommendations={['Check the evidence.']}
    />,
  )
  const overview = screen.getByRole('figure', { name: 'Test outcomes' })
  expect(overview).toHaveTextContent('1 passed')
  expect(overview).toHaveTextContent('1 failed')
  expect(overview).toHaveTextContent('1 unverified')
  expect(overview.querySelectorAll('circle')).toHaveLength(3)
  const steps = screen.getByRole('figure', { name: 'Step outcomes' })
  expect(steps).toHaveTextContent('3 steps')
  expect(steps).toHaveTextContent('1.22 s total step time')
  expect(steps).toHaveTextContent('1 skipped')
  expect(screen.queryByText(/Do not count this/)).toBeNull()
  expect(screen.getByText('Missing message')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Show me where' })).toHaveAttribute('href', '/failure')
  expect(screen.getByRole('link', { name: 'Screenshot' })).toHaveAttribute('href', '/screenshot')
  const filter = screen.getByRole('combobox', { name: 'Filter tests by outcome' })
  await user.selectOptions(filter, 'PASSED')
  expect(screen.queryByText('Empty search')).toBeNull()
  expect(screen.getByRole('link', { name: /Find a title/ })).toHaveAttribute('href', '/first-step')
  expect(screen.getByRole('link', { name: 'Test run details' })).toHaveAttribute(
    'href',
    '/test-runs/first?project=project',
  )
  await user.selectOptions(filter, 'UNVERIFIED')
  expect(screen.queryByRole('link', { name: 'Full report' })).toBeNull()
  expect(screen.getByText('Appraise could not verify the recorded evidence.')).toBeVisible()
  expect(within(overview).getByText('1 failed')).toBeVisible()
  await user.click(screen.getByText('More details and next steps'))
  expect(screen.getByText('Check the evidence.')).toBeVisible()
})

it('does not invent a duration or imply interactions for inspection-only evidence', () => {
  render(
    <JourneyResultsReport
      runs={[{ ...passed, steps: [{ ...passed.steps[0], durationMs: undefined }] }]}
      inspectionOnly
      scope={scope}
      risks={[]}
      recommendations={[]}
    />,
  )
  expect(screen.queryByText(/total step time/)).toBeNull()
  expect(screen.getByRole('complementary', { name: 'Coverage limitations' })).toHaveTextContent(
    'only checked page navigation',
  )
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('preserves the recorded check without presenting a requirement pass', () => {
  render(
    <JourneyResultsReport
      runs={[{ ...passed, title: 'Find “Explore”' }]}
      scope={scope}
      risks={[]}
      recommendations={[]}
      gaps={[
        {
          statement: 'Find posts using search',
          requirementId: 'search',
          reason: 'No verified search.',
          testRunIds: ['first'],
        },
      ]}
    />,
  )
  expect(screen.getByText('Requirement unverified')).toBeVisible()
  expect(screen.getByText('Coverage unverified')).toBeVisible()
  expect(screen.getByText('Find “Explore”')).toBeVisible()
  expect(screen.getByText('No verified search.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Test run details' })).toBeVisible()
})

it('keeps release review scoped to each scenario sharing a test run', () => {
  render(
    <JourneyResultsReport
      runs={['first-revision', 'second-revision'].map(scenarioRevisionId => ({ ...passed, scenarioRevisionId }))}
      scope={scope}
      risks={[]}
      recommendations={[]}
    />,
  )
  const links = screen.getAllByText('Release sign-off preview')
  expect(
    links.map(link =>
      new URL(link.getAttribute('href')!, 'https://appraise.local').searchParams.get('scenarioRevisionId'),
    ),
  ).toEqual(['first-revision', 'second-revision'])
})
