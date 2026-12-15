// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { JourneyStageTimeline } from './journey-stage-timeline'
import { ScenarioClarification } from './scenario-clarification'
vi.mock('./journey-status-observation', () => ({
  useJourneyStatusObservationContext: () => ({ snapshot: null, isOutdated: false }),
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
