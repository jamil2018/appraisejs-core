// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/actions/conversation/coverage-review-actions', () => ({ decideCoverageReview: mocks.action }))

import { CoverageReview } from './coverage-review'

const review = {
  repository: 'Repository checked at abc123',
  notice: 'Review suggested replacements.',
  pairs: [
    {
      hash: 'pair-1',
      older: { id: 'old', title: 'Old search check' },
      replacement: { id: 'new', title: 'New search check' },
      module: 'Search',
      reason: 'The new case checks the updated search contract.',
      blocked: null,
    },
    {
      hash: 'pair-2',
      older: { id: 'protected', title: 'Shared search check' },
      replacement: { id: 'replacement', title: 'Other search check' },
      module: 'Search',
      reason: 'Potential replacement.',
      blocked: 'This case has an active Journey claim.',
    },
  ],
}

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  mocks.action.mockResolvedValue({ success: true })
})

it('shows evidence and case links, and archives only after explicit confirmation', async () => {
  const user = userEvent.setup()
  render(<CoverageReview projectId="fixture" review={review} />)
  expect(screen.getByRole('heading', { name: 'Coverage review' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Old search check' }).getAttribute('href')).toContain('project=fixture')
  expect(screen.getByText('This case has an active Journey claim.')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'Archive older test' })).toHaveLength(1)
  expect(mocks.action).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Archive older test' }))
  expect(mocks.action).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Confirm archive' }))
  await waitFor(() =>
    expect(mocks.action).toHaveBeenCalledWith({ projectId: 'fixture', hash: 'pair-1', decision: 'ARCHIVE' }),
  )
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1))
})

it('keeps both tests and reports action errors', async () => {
  mocks.action.mockResolvedValue({ success: false, error: 'The review changed.' })
  const user = userEvent.setup()
  render(<CoverageReview projectId="fixture" review={review} />)
  await user.click(screen.getAllByRole('button', { name: 'Keep both' })[0]!)
  await waitFor(() =>
    expect(mocks.action).toHaveBeenCalledWith({ projectId: 'fixture', hash: 'pair-1', decision: 'KEEP' }),
  )
  expect((await screen.findByRole('alert')).textContent).toContain('The review changed.')
  expect(mocks.refresh).not.toHaveBeenCalled()
})

it('distinguishes coverage recommendations from an archive for protected tests', async () => {
  const user = userEvent.setup()
  render(
    <CoverageReview projectId="fixture" review={{ ...review, pairs: [{ ...review.pairs[1], coverageOnly: true }] }} />,
  )
  expect(screen.queryByRole('button', { name: 'Archive older test' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Mark superseded in coverage' }))
  expect(mocks.action).toHaveBeenCalledWith({ projectId: 'fixture', hash: 'pair-2', decision: 'SUPERSEDE' })
})
