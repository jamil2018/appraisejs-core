// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { JourneyActivity, JourneyStageLabel } from './journey-activity'

const state = vi.hoisted(() => ({
  snapshot: {
    closed: false,
    lifecycle: {
      stage: 'SCENARIO_DESIGN',
      status: 'ACTIVE',
      activeRevisionIds: { analysis: 'approved' },
      analysisReviewHash: null,
    },
    attention: {
      unresolvedQuestionCount: 0,
      activeBlockers: [],
      awaitingExecutionConsent: false,
      providerReconciliationRequired: undefined as true | undefined,
    },
    runtimeStatus: 'RUNNING',
    activity: { running: true, role: 'TEST_SCENARIO_DESIGNER', criteriaSubmissionInterrupted: false } as {
      id?: string
      running: boolean
      role: string
      criteriaSubmissionInterrupted: boolean
      criteriaSubmissionRejection?: 'MISSING_INTAKE_TRACE' | 'CANONICAL_REJECTED'
      browserIssue?: string
      phase?: { kind: string; path?: string; retry?: number }
    },
    agentProgress: undefined as { attemptId: string; active: boolean; events: string[] } | undefined,
  },
  isOutdated: false,
}))
vi.mock('./journey-status-observation', () => ({
  useJourneyStatusObservationContext: () => state,
  useJourneyStatusFreshness: () => ({
    newerVersionAvailable: true,
    loadingNewerVersion: false,
    loadNewerVersion: vi.fn(),
  }),
}))

it('shows inactive design status when no checks or authorization are available', () => {
  render(
    <JourneyActivity
      stage="SCENARIO_DESIGN"
      status="ACTIVE"
      designStatus="NO_CHECKS"
      reviewing={false}
      question={false}
      readyToRun={false}
      revision={false}
      analyzingEnabled
      legacy={false}
      blocked={false}
      consent={false}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('No automatic browser checks are available')
  expect(screen.queryByText('Checking the approved page')).toBeNull()
})

it('shows current work while another tab advances a previously open criteria review', () => {
  render(
    <>
      <JourneyStageLabel stage="ANALYSIS_REVIEW" question />
      <JourneyActivity
        stage="ANALYSIS_REVIEW"
        status="ACTIVE"
        reviewing
        question
        readyToRun={false}
        revision={false}
        analyzingEnabled={false}
        legacy={false}
        blocked={false}
        consent={false}
      />
    </>,
  )
  expect(screen.getByText('Scenarios')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('Designing test scenarios')
  expect(screen.getByRole('button', { name: 'View update' })).toBeEnabled()
})

it('explains why criteria approval is unavailable after the agent returns from drafting', () => {
  const original = state.snapshot
  try {
    state.snapshot = {
      ...original,
      lifecycle: { ...original.lifecycle, stage: 'ANALYSIS' },
      runtimeStatus: 'RECOVERY',
      activity: { running: false, role: 'REQUIREMENT_ANALYZER', criteriaSubmissionInterrupted: true },
    }
    render(
      <JourneyActivity
        stage="ANALYSIS"
        status="ACTIVE"
        reviewing
        question={false}
        readyToRun={false}
        revision
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Agent stalled while submitting acceptance criteria')
    expect(screen.getByText(/Approval is unavailable until the submission is recovered/)).toBeVisible()
  } finally {
    state.snapshot = original
  }
})

it('shows the specific reason when the environment reference is missing', () => {
  const original = state.snapshot
  try {
    state.snapshot = {
      ...original,
      lifecycle: { ...original.lifecycle, stage: 'ANALYSIS' },
      runtimeStatus: 'RECOVERY',
      activity: {
        running: false,
        role: 'REQUIREMENT_ANALYZER',
        criteriaSubmissionInterrupted: true,
        criteriaSubmissionRejection: 'MISSING_INTAKE_TRACE',
      },
    }
    render(
      <JourneyActivity
        stage="ANALYSIS"
        status="ACTIVE"
        reviewing
        question={false}
        readyToRun={false}
        revision
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Criteria rejected')
    expect(screen.getByText(/agent left out a required reference/)).toBeVisible()
  } finally {
    state.snapshot = original
  }
})

it('identifies the operator decision after the real run completes', () => {
  const original = state.snapshot
  try {
    state.snapshot = { ...original, lifecycle: { ...original.lifecycle, stage: 'TRIAGE' }, runtimeStatus: 'WAITING' }
    render(
      <JourneyActivity
        stage="TRIAGE"
        status="ACTIVE"
        awaitingReportReview
        reviewing={false}
        readyToRun={false}
        question={false}
        revision={false}
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Test run complete. Review the results.')
  } finally {
    state.snapshot = original
  }
})

it('shows the earlier dispatch hold as queued work in the chat', () => {
  const original = state.snapshot
  try {
    state.snapshot = {
      ...original,
      lifecycle: { ...original.lifecycle, stage: 'ANALYSIS' },
      runtimeStatus: 'QUEUED',
      activity: { running: false, role: 'REQUIREMENT_ANALYZER', criteriaSubmissionInterrupted: false },
      attention: { ...original.attention, providerReconciliationRequired: true },
    }
    render(
      <JourneyActivity
        stage="ANALYSIS"
        status="ACTIVE"
        reviewing={false}
        question={false}
        readyToRun={false}
        revision={false}
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent(
      'Queued · This Journey has a dispatch that needs reconciliation',
    )
  } finally {
    state.snapshot = original
  }
})

it('distinguishes agent review failure from browser capture failure', () => {
  const original = state.snapshot
  try {
    state.snapshot = {
      ...original,
      lifecycle: { ...original.lifecycle, stage: 'DISCOVERY' },
      runtimeStatus: 'RECOVERY',
      activity: { running: false, role: 'SCOUT', criteriaSubmissionInterrupted: false },
    }
    render(
      <JourneyActivity
        stage="DISCOVERY"
        status="ACTIVE"
        reviewing={false}
        question={false}
        readyToRun={false}
        revision={false}
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Page captured. The agent couldn’t finish reviewing it.')
  } finally {
    state.snapshot = original
  }
})

it('changes the live icon and text only for the current attempt and stops motion when stale', () => {
  const original = state.snapshot
  try {
    const activity = { ...original.activity, id: 'current' }
    const panel = () => (
      <JourneyActivity
        stage="SCENARIO_DESIGN"
        status="ACTIVE"
        reviewing={false}
        question={false}
        readyToRun={false}
        revision={false}
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />
    )
    state.snapshot = {
      ...original,
      activity,
      agentProgress: { attemptId: 'previous', active: true, events: ['CHECKING_RESPONSE'] },
    }
    const view = render(panel())
    const expectWork = (icon: string, label: string) => {
      const status = screen.getByRole('status')
      expect(status).toHaveTextContent(label)
      expect(status.querySelector('svg')).toHaveAttribute('data-agent-icon', icon)
      expect(status).toHaveClass('text-muted-foreground')
    }
    expectWork('layout', 'Designing test scenarios')
    function update() {
      view.rerender(panel())
    }
    state.snapshot.agentProgress = { attemptId: 'current', active: true, events: ['CHECKING_RESPONSE'] }
    update()
    expectWork('verify', 'Checking the response')
    state.snapshot = {
      ...original,
      lifecycle: { ...original.lifecycle, stage: 'ANALYSIS' },
      activity: { ...activity, role: 'REQUIREMENT_ANALYZER', phase: { kind: 'INSPECTING', path: '/inventory' } },
    }
    update()
    expectWork('browser', 'Inspecting /inventory')
    state.snapshot.activity.phase = { kind: 'WRITING' }
    update()
    expectWork('write', 'Drafting acceptance criteria')
    state.isOutdated = true
    update()
    expect(screen.getByRole('status')).toHaveTextContent('Connection interrupted')
    expect(view.container.querySelector('[data-agent-icon]')).toBeNull()
  } finally {
    state.snapshot = original
    state.isOutdated = false
  }
})

it('shows each automatic retry and explains the limit without exposing raw errors', () => {
  const original = state.snapshot
  try {
    const activity = {
      running: true,
      role: 'REQUIREMENT_ANALYZER',
      criteriaSubmissionInterrupted: false,
      phase: { kind: 'INSPECTING', path: '/', retry: 1 },
    }
    state.snapshot = { ...original, lifecycle: { ...original.lifecycle, stage: 'ANALYSIS' }, activity }
    const content = () => (
      <JourneyActivity
        stage="ANALYSIS"
        status="ACTIVE"
        reviewing={false}
        question={false}
        readyToRun={false}
        revision={false}
        analyzingEnabled
        legacy={false}
        blocked={false}
        consent={false}
      />
    )
    const view = render(content())
    expect(screen.getByRole('status')).toHaveTextContent('Retrying browser exploration · 1 of 2')
    state.snapshot = {
      ...state.snapshot,
      runtimeStatus: 'RECOVERY',
      activity: { ...activity, running: false, browserIssue: 'UNREACHABLE', phase: { ...activity.phase, retry: 2 } },
    }
    view.rerender(content())
    expect(screen.getByRole('status')).toHaveTextContent('Browser exploration failed after 3 attempts')
    expect(screen.getByText(/private window/)).toBeVisible()
  } finally {
    state.snapshot = original
  }
})
