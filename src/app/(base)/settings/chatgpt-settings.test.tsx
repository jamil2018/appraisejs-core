// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { ChatGptSettings } from './chatgpt-settings'

const actions = vi.hoisted(() => ({
  beginChatGptConnection: vi.fn().mockResolvedValue({ state: 'storage-unavailable' }),
  readChatGptConnection: vi.fn(),
  readChatGptProfiles: vi.fn().mockResolvedValue([]),
  cancelChatGptConnection: vi.fn(),
  disconnectChatGptConnection: vi.fn(),
}))
vi.mock('@/actions/provider-connection/chatgpt-actions', () => actions)

it('offers no browser link or destructive reset when key preparation fails', async () => {
  render(<ChatGptSettings initialStatus={{ state: 'disconnected' }} profiles={[]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect ChatGPT' }))
  expect(await screen.findByText(/couldn’t save or verify/)).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByText('Clear local connection')).toBeNull()
})

it.each([
  ['connected', 'Account authorized.'],
  ['storage-unavailable', 'couldn’t save or verify'],
])('keeps the app pending until polling returns %s', async (state, message) => {
  vi.useFakeTimers()
  try {
    actions.readChatGptConnection.mockResolvedValueOnce({ state })
    render(<ChatGptSettings initialStatus={{ state: 'verifying' }} profiles={[]} />)
    expect(screen.getByRole('status')).toHaveTextContent('Finishing sign-in')
    await act(async () => vi.advanceTimersByTimeAsync(1800))
    expect(screen.getByRole('status')).toHaveTextContent(message)
    expect(Boolean(screen.queryByText('Clear local connection'))).toBe(state === 'connected')
  } finally {
    vi.useRealTimers()
  }
})
