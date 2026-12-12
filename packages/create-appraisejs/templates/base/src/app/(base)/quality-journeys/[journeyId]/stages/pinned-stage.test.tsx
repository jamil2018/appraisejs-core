// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PinnedStage } from './pinned-stage'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/services/coordinator/journey-stage-gate', () => ({ readJourneyStageGate: read }))

it('hides absent stages and renders the exact pinned version and blocking finding', async () => {
  const scope = { journeyId: 'journey', targetProjectId: 'project', executionCycleId: 'execution-r1' }
  const props = { scope, point: 'AFTER_RESULTS' as const }
  read.mockResolvedValueOnce(null)
  expect(await PinnedStage(props)).toBeNull()
  read.mockResolvedValueOnce({
    version: {
      version: 1,
      definitionHash: 'h1',
      definition: {
        title: 'Release review',
        behavior: { mode: 'REQUIRE_READY' },
        presentation: { layout: 'CHECKLIST' },
      },
    },
    finding: { summary: 'The recorded test failed.', items: ['Open failed step.'] },
    input: { kind: 'RUN_EVIDENCE', result: 'FAILED' },
    blocked: true,
  })
  render(await PinnedStage(props))
  expect(read).toHaveBeenLastCalledWith(scope, 'AFTER_RESULTS')
  expect(screen.getByText(/Version 1/)).toBeVisible()
  expect(screen.getByRole('region', { name: 'Release review' })).toHaveTextContent('The recorded test failed.')
  expect(screen.getByText(/Closure requires verified passing results/)).toHaveAttribute('role', 'status')
})
