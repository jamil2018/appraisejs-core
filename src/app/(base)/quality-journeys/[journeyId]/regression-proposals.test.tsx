// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RegressionProposals } from './regression-proposals'

const mocks = vi.hoisted(() => ({ suggest: vi.fn(), change: vi.fn(), refresh: vi.fn() }))
vi.mock('./regression-proposals-action', () => ({ regressionProposalsAction: mocks.suggest }))
vi.mock('@/actions/coordinator/journey-designer-actions', () => ({ changeApprovedCriteriaAction: mocks.change }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))

it('requests a fresh review only for selected proposals with their evidence and current revision', async () => {
  const scope = { projectId: 'p', journeyId: 'j', expectedStateHash: 'current' }
  const item = {
    title: 'Keep selected region',
    action: 'Choose a region',
    expected: 'Region stays visible',
    source: 'Region was reset',
    transform: 'NONE',
    feature: 'Regions',
  }
  mocks.suggest.mockResolvedValue({
    data: { version: 5, items: [item, { ...item, title: 'Another case', action: 'Edit a note' }] },
  })
  mocks.change.mockResolvedValue({ success: true })
  render(<RegressionProposals {...scope} />)
  expect(mocks.suggest).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Suggest regressions' }))
  const first = await screen.findByRole('checkbox', { name: item.title })
  expect(mocks.suggest).toHaveBeenCalledWith(scope)
  expect(mocks.change).not.toHaveBeenCalled()
  expect(screen.getAllByText(item.source)).toHaveLength(2)
  fireEvent.click(first)
  fireEvent.click(screen.getByRole('button', { name: 'Revise criteria (1)' }))
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce())
  expect(mocks.change).toHaveBeenCalledWith({
    ...scope,
    version: 5,
    feedback: expect.stringContaining(JSON.stringify(item)),
  })
  expect(mocks.change.mock.calls[0][0].feedback).not.toContain('Another case')
})
