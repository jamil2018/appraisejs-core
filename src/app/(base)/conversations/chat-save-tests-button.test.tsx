// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatSaveTestsButton } from './chat-save-tests-button'

const { refresh, save } = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/actions/conversation/drafted-test-actions', () => ({ confirmDraftedTestsAction: save }))

const order = { projectId: 'shop', conversationId: 'chat', messageId: 'message', reviewHash: 'a'.repeat(64) }
afterEach(() => {
  vi.clearAllMocks()
  cleanup()
})

it('sends only the selected review after a click and refreshes the saved preview', async () => {
  save.mockResolvedValueOnce({ success: true })
  render(<ChatSaveTestsButton {...order} />)
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Save tests' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  expect(save).toHaveBeenCalledWith(order)
})

it('keeps the error visible when the placement is no longer available', async () => {
  save.mockResolvedValueOnce({ success: false, error: 'Placement changed' })
  render(<ChatSaveTestsButton {...order} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save tests' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Placement changed')
})
