// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { JourneyStageTimeline } from './journey-stage-timeline'
import { JourneyRunCockpit } from './journey-run-cockpit'
import { StageWorking } from './stage-messages'
import { JourneyActivity } from './journey-activity'
import { scenarioGaps } from '@/lib/quality-journey/scenario-clarification'
import { ScenarioClarification } from './scenario-clarification'
const live = vi.hoisted(() => ({ snapshot: null as object | null, isOutdated: false }))
vi.mock('./journey-status-observation', () => ({
  useJourneyStatusObservationContext: () => live,
  useJourneyStatusFreshness: () => ({}),
}))
vi.mock('../quality-journey-actions', () => ({ checkScenarioPagesAction: vi.fn() }))

it('keeps earlier dots connected and distinguishes work, questions, and handoff', async () => {
  const props = {
    activity: [
      { stage: 'ANALYSIS', id: 'one', kind: 'entered', at: 0 },
      { stage: 'DISCOVERY', id: 'two', kind: 'entered', at: 1 },
    ] as const,
    messages: [],
    status: 'ACTIVE',
    followLive: true,
    isPartialHistory: false,
    lastSavedOrdinal: 0,
  }
  const base = { ...props, activity: [...props.activity] }
  const { rerender } = render(<JourneyStageTimeline {...base} stage="DISCOVERY" working />)
  const list = screen.getByRole('list', { name: 'Agent stages' })
  const states = () => Array.from(list.children).map(row => row.getAttribute('data-state'))
  expect(states()).toEqual(['complete', 'working'])
  const revise = vi.fn()
  const work = (
    <ScenarioClarification
      journeyId="id"
      expectedStateHash="state"
      expectedReviewHash="review"
      actions={[]}
      questions={[{ prompt: 'Which checkout?', options: ['Guest', 'Member'] }]}
      pending={false}
      onRevise={revise}
    />
  )
  rerender(<JourneyStageTimeline {...base} stage="SCENARIO_REVIEW" currentWork={work} />)
  await waitFor(() => expect(states()).toEqual(['complete', 'complete', 'question']))
  expect(list.querySelectorAll('li[data-state] > span[aria-hidden]')).toHaveLength(5)
  fireEvent.click(screen.getByRole('button', { name: 'Other' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Both paths' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record answer' }))
  expect(revise).toHaveBeenCalledWith(expect.stringContaining('Which checkout? Both paths'))
  rerender(<JourneyStageTimeline {...base} stage="SCENARIO_DESIGN" working />)
  expect(states()).toEqual(['complete', 'complete', 'working'])
})

it('logs observed pages and merges a live completion with its saved attempt exactly once', () => {
  const props = {
    stage: 'ANALYSIS',
    status: 'ACTIVE',
    followLive: true,
    isPartialHistory: false,
    lastSavedOrdinal: 0,
    messages: [],
  }
  const activity = [
    { stage: 'ANALYSIS' as const, id: 'done', kind: 'completed' as const, role: 'REQUIREMENT_ANALYZER', at: 1 },
  ]
  try {
    const snapshot = {
      lifecycle: { stage: 'ANALYSIS', status: 'ACTIVE' },
      agentProgress: {
        stage: 'ANALYSIS',
        role: 'REQUIREMENT_ANALYZER',
        attemptId: 'done',
        events: ['RESULT_RECORDED'],
      },
    }
    live.snapshot = snapshot
    const view = render(<JourneyStageTimeline {...props} activity={[]} />)
    expect(screen.queryByText(/in the browser/)).toBeNull()
    expect(screen.getByText('Analyzed requirements')).toBeVisible()
    live.snapshot = { ...snapshot, browsedPages: 2 }
    view.rerender(<JourneyStageTimeline {...props} activity={activity} />)
    expect(screen.getByRole('list', { name: 'Stage messages' })).toHaveTextContent('Opened 2 pages in the browser')
    expect(screen.getAllByText('Analyzed requirements')).toHaveLength(1)
  } finally {
    live.snapshot = null
  }
})

it('keeps one plain message for each design task including separate design revisions', () => {
  const events = [
    { stage: 'DISCOVERY' as const, role: 'SCOUT', id: 'scout' },
    { stage: 'DISCOVERY' as const, role: 'RESOURCE_EXPLORER', id: 'resources' },
    { stage: 'SCENARIO_DESIGN' as const, role: 'TEST_SCENARIO_DESIGNER', id: 'draft' },
    { stage: 'SCENARIO_DESIGN' as const, role: 'TEST_SCENARIO_DESIGNER', id: 'revision' },
  ]
  const messages = [
    'Reviewed the search box.',
    'Matched the search steps.',
    'Drafted the search scenarios.',
    'Revised the expected outcomes.',
  ]
  const { container } = render(
    <JourneyStageTimeline
      stage="SCENARIO_DESIGN"
      status="ACTIVE"
      followLive
      unifiedDesign
      lastSavedOrdinal={4}
      isPartialHistory={false}
      activity={events.flatMap(({ stage, id, role }, at) => [
        { stage, id: id + '-entered', kind: 'entered' as const, at },
        { stage, id, role, kind: 'completed' as const, at },
      ])}
      messages={events.map(({ stage, id }, i) => ({
        stage,
        attemptId: id,
        id: 'note-' + id,
        ordinal: i + 1,
        content: messages[i],
      }))}
    />,
  )
  const list = screen.getByRole('list', { name: 'Stage messages' })
  expect(Array.from(list.children, item => item.textContent)).toEqual([
    'The criteria are approved. Next I’m finding out what can be tested on the pages.',
    ...messages,
  ])
  expect(container.querySelectorAll('summary')).toHaveLength(1)
  expect(container.querySelector('svg')).toBeNull()
  expect(container).not.toHaveTextContent(/Designed test scenarios|Earlier activity/)
})

it('uses the browser checkpoint as the only live status until the child finishes', () => {
  const props = {
    stage: 'DISCOVERY',
    status: 'ACTIVE',
    followLive: true,
    unifiedDesign: true,
    activity: [],
    lastSavedOrdinal: 0,
    isPartialHistory: false,
    messages: [],
    working: true,
    stageStatus: (
      <JourneyActivity
        stage="DISCOVERY"
        status="ACTIVE"
        designStatus="RUNNING"
        analyzingEnabled
        legacy={false}
        readyToRun={false}
        question={false}
        consent={false}
        blocked={false}
        reviewing={false}
        revision={false}
      />
    ),
  }
  const { container, rerender } = render(
    <JourneyStageTimeline
      {...props}
      currentWork={<StageWorking kind="verify">Checking scenario outcomes</StageWorking>}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('Checking scenario outcomes')
  expect(container.querySelectorAll('[data-agent-icon]')).toHaveLength(1)
  expect(container.querySelector('[data-agent-icon="verify"]')).toBeVisible()
  expect(container).not.toHaveTextContent('Checking the approved examples')
  rerender(<JourneyStageTimeline {...props} />)
  expect(screen.getByRole('status')).toHaveTextContent('Checking the approved examples')
})

it('shows the current step and live outcomes from the existing run cockpit only for the selected active run', async () => {
  const read = vi.fn().mockResolvedValue(
    Response.json({
      status: 'RUNNING',
      name: 'Search',
      result: 'PENDING',
      cases: [{ id: 'case', title: 'Search', state: 'RUNNING' }],
      selected: {
        id: 'case',
        title: 'Search',
        source: 'live',
        totalSteps: 2,
        steps: [
          { index: 0, label: 'Open the page', state: 'PASSED' },
          { index: 1, label: 'Check the results', state: 'RUNNING' },
        ],
      },
    }),
  )
  vi.stubGlobal('fetch', read)
  const props = {
    stage: 'EXECUTION',
    status: 'ACTIVE',
    followLive: true,
    activity: [],
    lastSavedOrdinal: 0,
    isPartialHistory: false,
    messages: [],
    working: true,
    stageStatus: (
      <JourneyActivity
        stage="EXECUTION"
        status="ACTIVE"
        executionActivity="running"
        analyzingEnabled
        legacy={false}
        readyToRun={false}
        question={false}
        consent={false}
        blocked={false}
        reviewing={false}
        revision={false}
      />
    ),
    currentWork: <JourneyRunCockpit projectId="project" runs={[{ testRunId: 'run', status: 'RUNNING' }]} />,
  }
  const view = render(<JourneyStageTimeline {...props} runningTestIds={['run']} />)
  try {
    expect(await screen.findByText('Running step 2 of 2 · Check the results')).toBeVisible()
    expect(screen.getByRole('list', { name: 'Stage messages' })).toHaveTextContent('Open the page')
    expect(read).toHaveBeenCalledOnce()
    expect(screen.queryByRole('region', { name: 'Test steps' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Active tests' })).toBeNull()
    expect(view.container.querySelectorAll('[data-agent-icon]')).toHaveLength(1)
    view.rerender(<JourneyStageTimeline {...props} runningTestIds={['another-run']} />)
    expect(screen.queryByText(/Running step 2/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Stage messages' })).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('lets the scenario author mix multiple and single choices without advancing on a toggle', () => {
  const revise = vi.fn()
  const gaps = scenarioGaps({
    behavioralIntentJson: '{}',
    enrichmentJson: JSON.stringify({
      feasibilityNotes: [
        'Question (multiple) — Which triggers?',
        'Option — Enter',
        'Option — Click',
        'Question — Which page?',
        'Option — Home',
        'Option — Explore',
      ],
    }),
  })
  expect(gaps.blocked).toBe(true)
  render(
    <ScenarioClarification
      journeyId="id"
      expectedStateHash="state"
      expectedReviewHash="review"
      actions={[]}
      questions={gaps.questions}
      pending={false}
      onRevise={revise}
    />,
  )
  for (const name of ['Enter', 'Click']) fireEvent.click(screen.getByRole('checkbox', { name }))
  expect(screen.queryByText('Which page?')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Record answer' }))
  expect(revise).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Home' }))
  expect(revise).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('Which triggers?\n• Enter\n• Click\nWhich page? Home'),
  )
})

it('keeps discussion immediately before the active stage after approval advances it', () => {
  const shared = {
    activity: [
      { stage: 'ANALYSIS' as const, id: 'one', kind: 'entered' as const, at: 0 },
      { stage: 'DISCOVERY' as const, id: 'two', kind: 'entered' as const, at: 1 },
    ],
    messages: [],
    status: 'ACTIVE',
    followLive: true,
    isPartialHistory: false,
    lastSavedOrdinal: 0,
    discussion: (
      <div>
        Last agent response <span>Analysis approved</span>
      </div>
    ),
  }
  const view = render(
    <JourneyStageTimeline {...shared} stage="ANALYSIS_REVIEW" currentWork={<button>Approve criteria</button>} />,
  )
  const list = screen.getByRole('list', { name: 'Agent stages' })
  const order = () => Array.from(list.children).map(child => child.textContent)
  const discussionLine = () =>
    screen.getByText('Last agent response').closest('li')?.querySelector(':scope > span[aria-hidden="true"]')
  expect(discussionLine()).toBeNull()
  expect(order()).toEqual([
    expect.stringContaining('Last agent response'),
    expect.stringContaining('Approve criteria'),
    expect.stringContaining('Inspection'),
  ])
  expect(list.querySelectorAll('#current-work')).toHaveLength(1)
  view.rerender(
    <JourneyStageTimeline {...shared} stage="DISCOVERY" currentWork={<button>Continue discovery</button>} />,
  )
  expect(order()).toEqual([
    expect.stringContaining('Requirements'),
    expect.stringContaining('Last agent response'),
    expect.stringContaining('Continue discovery'),
  ])
  expect(discussionLine()).toHaveClass('absolute', 'top-5', '-bottom-5', 'left-1')
  expect(discussionLine()?.parentElement).toHaveClass('relative')
  expect(list.querySelectorAll('#current-work')).toHaveLength(1)
})

it('keeps the messages about the results once the report is ready', () => {
  live.snapshot = null
  render(
    <JourneyStageTimeline
      activity={[]}
      hasReport
      stage="REPORT_REVIEW"
      status="ACTIVE"
      followLive
      isPartialHistory={false}
      lastSavedOrdinal={1}
      messages={[{ id: 'outcome', ordinal: 1, stage: 'TRIAGE', content: 'I checked the results: 4 passed.' }]}
    />,
  )
  expect(screen.getByText('I checked the results: 4 passed.')).toBeVisible()
})
