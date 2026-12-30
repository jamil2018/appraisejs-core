// @vitest-environment jsdom

import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ replace: vi.fn(), confirm: vi.fn(), toast: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('../../../quality-journey-actions', () => ({ confirmQualityJourneyDraftAction: mocks.confirm }))

import { clearJourneyStart, saveJourneyStart, type JourneyStartRequest } from '../../../journey-start-request'
import { JourneyStart } from './journey-start'

const input: JourneyStartRequest['input'] = {
  draftId: 'draft-1',
  expectedVersion: 2,
  expectedDraftHash: 'sha256:draft',
  requirementHash: 'sha256:brief',
  browserGrant: { environmentId: 'environment-1', baseUrl: 'http://127.0.0.1/', scopeVersion: 1, recheck: true },
  autonomy: 'ASK',
}
const started = { success: true, data: { journeyId: 'journey-1' } }

function view(journeyId?: string) {
  return (
    <StrictMode>
      <JourneyStart
        draftId="draft-1"
        projectId="project-1"
        title="Checkout tests"
        objective="Check checkout."
        provider="CURSOR"
        journeyId={journeyId}
      />
    </StrictMode>
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  clearJourneyStart('draft-1')
})

it('shows the brief while preparing, starts once, then opens the Journey', async () => {
  saveJourneyStart({ input, editHref: '/conversations/chat' })
  let finish!: (value: typeof started) => void
  mocks.confirm.mockReturnValue(new Promise(resolve => (finish = resolve)))
  render(view())
  expect(screen.getByRole('status')).toHaveTextContent('Preparing your Journey')
  expect(screen.getByRole('listitem', { name: 'Your original brief' })).toHaveTextContent('Check checkout.')
  expect(mocks.replace).not.toHaveBeenCalled()
  await act(async () => finish(started))
  expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(input, 'project-1')
  expect(mocks.replace).toHaveBeenCalledExactlyOnceWith('/quality-journeys/journey-1?project=project-1')
})

it.each([
  [() => mocks.confirm.mockResolvedValueOnce({ success: false, error: 'Sign in to Grok Build.' }), /Sign in to Grok/],
  [() => mocks.confirm.mockRejectedValueOnce(new Error('offline')), /connection was interrupted/],
])('explains a failed start and retries the same request %#', async (fail, message) => {
  saveJourneyStart({ input, editHref: '/conversations/chat' })
  fail()
  render(view())
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.getByRole('link', { name: 'Edit brief' })).toHaveAttribute('href', '/conversations/chat')
  expect(mocks.replace).not.toHaveBeenCalled()

  mocks.confirm.mockResolvedValue(started)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
  expect(screen.getByRole('group', { name: 'Journey start' })).toHaveFocus()
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/quality-journeys/journey-1?project=project-1'))
  expect(mocks.confirm).toHaveBeenLastCalledWith(input, 'project-1')
})

it('does not pull the person back after they leave', async () => {
  saveJourneyStart({ input, editHref: '/conversations/chat' })
  let finish!: (value: typeof started) => void
  mocks.confirm.mockReturnValue(new Promise(resolve => (finish = resolve)))
  const { unmount } = render(view())
  unmount()
  await act(async () => finish(started))
  expect(mocks.replace).not.toHaveBeenCalled()
})

it.each([
  [undefined, '/quality-journeys/drafts/draft-1?project=project-1'],
  ['journey-1', '/quality-journeys/journey-1?project=project-1'],
])('never starts a Journey from an opened address %#', async (journeyId, destination) => {
  render(view(journeyId))
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(destination))
  expect(mocks.confirm).not.toHaveBeenCalled()
})
