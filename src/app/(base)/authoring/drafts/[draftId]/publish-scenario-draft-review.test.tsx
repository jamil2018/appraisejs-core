// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { PublishScenarioDraftReview } from './publish-scenario-draft-review'

const mocks = vi.hoisted(() => ({ publish: vi.fn(), refresh: vi.fn() }))
vi.mock('@/actions/authoring/authoring-actions', () => ({ publishReviewedScenarioDraft: mocks.publish }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))

const selection = { projectId: 'project-a', draftId: 'draft-a', draftVersion: 2, suiteId: 'suite-a' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.publish.mockResolvedValue({ caseId: 'case-a', version: 2 })
  vi.stubGlobal('crypto', { randomUUID: () => 'request-a' })
})

it('requires an eligible saved review and publishes only after an explicit click', async () => {
  const view = render(
    <PublishScenarioDraftReview selection={selection} reviewHash={'a'.repeat(64)} canPublish={false} />,
  )
  expect(screen.getByRole('button', { name: 'Publish to suite' })).toBeDisabled()
  expect(mocks.publish).not.toHaveBeenCalled()
  view.rerender(<PublishScenarioDraftReview selection={selection} reviewHash={'a'.repeat(64)} canPublish />)
  fireEvent.click(screen.getByRole('button', { name: 'Publish to suite' }))
  await waitFor(() =>
    expect(mocks.publish).toHaveBeenCalledWith({ ...selection, reviewHash: 'a'.repeat(64), requestId: 'request-a' }),
  )
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1))
})

it('shows publication refusal and lets the user refresh the saved review', async () => {
  mocks.publish.mockResolvedValue({ error: 'The saved review changed.' })
  render(<PublishScenarioDraftReview selection={selection} reviewHash={'a'.repeat(64)} canPublish />)
  fireEvent.click(screen.getByRole('button', { name: 'Publish to suite' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The saved review changed.')
  fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }))
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})
