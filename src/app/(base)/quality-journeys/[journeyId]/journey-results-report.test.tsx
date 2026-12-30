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

const failed: Run = {
  ...passed,
  testRunId: 'failed',
  outcome: 'FAILED',
  result: 'FAILED',
  title: 'Empty search',
  failure: { kind: 'BUG', happened: 'The page showed no message.', why: 'It passed before.', next: 'Check the app.' },
  steps: [
    {
      ...passed.steps[0],
      id: 'failed-step',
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
const requirement = (id: string, outcome: string, rationale = 'Reviewed') => ({
  requirementId: id,
  statement: 'Requirement ' + id,
  outcome,
  rationale,
  testRunIds: [id],
  scenarioRevisionIds: [id + '-revision'],
})

it('answers what failed, why and what to do next before any detail is opened', async () => {
  const user = userEvent.setup()
  render(
    <JourneyResultsReport
      runs={[passed, failed, unverified]}
      requirements={[
        requirement('first', 'PASSED'),
        requirement('failed', 'FAILED'),
        // The saved review credits a run that can no longer be verified.
        requirement('unknown', 'PASSED'),
        requirement('never-started', 'PASSED'),
      ]}
      scope={scope}
      risks={['Search suggestions are unconfirmed.']}
      recommendations={['Check the evidence.']}
    />,
  )
  const result = screen.getByRole('region', { name: 'Result' })
  expect(within(result).getByRole('heading', { name: '1 of 4 requirements failed' })).toBeVisible()
  expect(
    within(result)
      .getAllByRole('listitem')
      .map(item => item.textContent),
  ).toEqual(['1 passed', '1 failed', '1 unverified', '1 not run'])
  expect(result).toHaveTextContent('3 tests · 1.22 s')
  const failure = screen.getByRole('article', { name: 'Empty search' })
  expect(failure).toHaveTextContent('Stopped at step 1 of 2 · Check the empty state')
  expect(failure).toHaveTextContent('Likely a bug')
  expect(failure).toHaveTextContent('The page showed no message.')
  expect(failure).toHaveTextContent('Next: Check the app.')
  expect(within(failure).getByRole('link', { name: 'Show me where' })).toHaveAttribute('href', '/failure')
  expect(within(failure).getByRole('link', { name: 'Screenshot' })).toHaveAttribute('href', '/screenshot')
  const open = screen.getByRole('region', { name: 'Not confirmed' })
  expect(open).toHaveTextContent('Requirement unknown')
  expect(open).toHaveTextContent('Appraise could not verify the recorded evidence.')
  expect(open).toHaveTextContent('The last run did not include this.')
  expect(screen.queryByText(/Do not count this/)).toBeNull()

  const tests = screen.getByRole('region', { name: 'Tests run' })
  expect(within(tests).getByText('Missing message')).not.toBeVisible()
  await user.click(within(tests).getByText('Empty search'))
  expect(within(tests).getByText('Missing message')).toBeVisible()
  await user.click(screen.getByText('More details and next steps'))
  expect(screen.getByText('Check the evidence.')).toBeVisible()
})

it('leaves a requirement open when its test failed but the review could not say why', () => {
  render(
    <JourneyResultsReport
      runs={[failed]}
      requirements={[requirement('failed', 'UNRESOLVED')]}
      scope={scope}
      risks={[]}
      recommendations={[]}
    />,
  )
  expect(screen.getByRole('heading', { name: 'The requirement was not confirmed' })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Not confirmed' })).toHaveTextContent('could not tell whether the app')
  expect(screen.getByRole('article', { name: 'Empty search' })).toBeVisible()
})

it('filters a long list of tests without changing the result', async () => {
  const user = userEvent.setup()
  const many = ['a', 'b', 'c', 'd'].map(testRunId => ({ ...passed, testRunId, title: 'Search ' + testRunId }))
  render(<JourneyResultsReport runs={[...many, failed, unverified]} scope={scope} risks={[]} recommendations={[]} />)
  const tests = screen.getByRole('region', { name: 'Tests run' })
  await user.selectOptions(screen.getByRole('combobox', { name: 'Filter tests by outcome' }), 'FAILED')
  expect(within(tests).queryByText('Search a')).toBeNull()
  expect(within(tests).getByText('Empty search')).toBeVisible()
  expect(screen.getByRole('heading', { name: '1 of 6 tests failed' })).toBeVisible()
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
  expect(screen.getByRole('region', { name: 'Result' })).toHaveTextContent(/1 test$/)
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
  expect(screen.getByRole('heading', { name: 'The test was not confirmed' })).toBeVisible()
  expect(screen.getByText('Coverage unverified')).toBeVisible()
  expect(screen.getByText('No verified search.')).toBeVisible()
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
