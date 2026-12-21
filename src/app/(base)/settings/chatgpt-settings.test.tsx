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
  updateChatGptBackground: vi.fn(),
}))
vi.mock('@/actions/provider-connection/chatgpt-actions', () => actions)

it('offers no browser link or destructive reset when key preparation fails', async () => {
  const tab = { document: document.implementation.createHTMLDocument(), close: vi.fn() }
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  try {
    render(<ChatGptSettings initialStatus={{ state: 'disconnected' }} profiles={[]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect ChatGPT' }))
    expect(await screen.findByText(/couldn’t save or verify/)).toBeVisible()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByText('Disconnect ChatGPT')).toBeNull()
    expect(tab.close).toHaveBeenCalledOnce()
  } finally {
    open.mockRestore()
  }
})

it.each([
  ['connected', 'Account authorized.'],
  ['storage-unavailable', 'couldn’t save or verify'],
])('keeps the app pending until polling returns %s', async (state, message) => {
  vi.useFakeTimers()
  try {
    actions.readChatGptConnection.mockResolvedValueOnce({
      state,
      grantId: state === 'connected' ? 'selected' : undefined,
    })
    render(<ChatGptSettings initialStatus={{ state: 'verifying' }} profiles={[]} />)
    expect(screen.getByRole('status')).toHaveTextContent('Finishing sign-in')
    await act(async () => vi.advanceTimersByTimeAsync(1800))
    expect(screen.getByRole('status')).toHaveTextContent(message)
    expect(Boolean(screen.queryByText('Disconnect ChatGPT'))).toBe(state === 'connected')
  } finally {
    vi.useRealTimers()
  }
})

it('reserves a detached tab on click and navigates only when consent is ready', async () => {
  const tab = {
    opener: window,
    document: document.implementation.createHTMLDocument(),
    location: { replace: vi.fn() },
    close: vi.fn(),
  }
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  const consent = Promise.withResolvers<{ state: string; authorizationUrl: string }>()
  actions.beginChatGptConnection.mockReturnValueOnce(consent.promise)
  try {
    render(<ChatGptSettings initialStatus={{ state: 'disconnected' }} profiles={[]} />)
    const titles = screen.getByRole('checkbox', { name: /suggest a chat title/i })
    expect(titles).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /continue new/i })).not.toBeChecked()
    fireEvent.click(titles)
    fireEvent.click(screen.getByRole('button', { name: 'Connect ChatGPT' }))
    expect(actions.beginChatGptConnection).toHaveBeenCalledWith(undefined, { titles: true, journeys: false })
    expect(tab.opener).toBeNull()
    expect(tab.location.replace).not.toHaveBeenCalled()
    const authorizationUrl = 'https://auth.openai.com/api/accounts/authorize'
    await act(async () => consent.resolve({ state: 'awaiting-consent', authorizationUrl }))
    expect(tab.location.replace).toHaveBeenCalledWith(authorizationUrl)
    expect(screen.getByRole('link')).toHaveAttribute('href', authorizationUrl)
  } finally {
    open.mockRestore()
  }
})

it('retains the direct link when a browser blocks the tab', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  try {
    actions.beginChatGptConnection.mockResolvedValueOnce({
      state: 'awaiting-consent',
      authorizationUrl: 'https://auth.openai.com/api/accounts/authorize',
    })
    render(<ChatGptSettings initialStatus={{ state: 'disconnected' }} profiles={[]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect ChatGPT' }))
    expect(await screen.findByRole('link')).toBeVisible()
  } finally {
    open.mockRestore()
  }
})

it('cancels the pending ChatGPT attempt without clearing the account', async () => {
  actions.cancelChatGptConnection.mockResolvedValueOnce({ state: 'disconnected' })
  render(
    <ChatGptSettings
      initialStatus={{
        state: 'awaiting-consent',
        attemptId: 'attempt',
        authorizationUrl: 'https://auth.openai.com/api/accounts/authorize',
      }}
      profiles={[]}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }))
  expect(await screen.findByRole('button', { name: 'Connect ChatGPT' })).toBeEnabled()
  expect(actions.cancelChatGptConnection).toHaveBeenCalledWith('attempt')
  expect(actions.disconnectChatGptConnection).not.toHaveBeenCalled()
})

it('revokes one choice and confirms Disconnect for a retained account after a storage error', async () => {
  const background = { titles: true, journeys: false, revision: 'original' }
  const status = { state: 'storage-unavailable' as const, grantId: 'grant', background }
  actions.updateChatGptBackground.mockResolvedValueOnce({ ...status, background: { ...background, titles: false } })
  actions.disconnectChatGptConnection.mockResolvedValueOnce({ state: 'revocation-unconfirmed' })
  render(<ChatGptSettings initialStatus={status} profiles={[]} />)
  const title = screen.getByRole('checkbox', { name: /suggest a chat title/i })
  expect(title).toBeChecked()
  await act(async () => fireEvent.click(title))
  expect(actions.updateChatGptBackground).toHaveBeenCalledWith({ ...background, titles: false, grantId: 'grant' })
  expect(title).not.toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect ChatGPT' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(actions.disconnectChatGptConnection).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect ChatGPT' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
  expect(await screen.findByText(/remote revocation was not confirmed/i)).toBeVisible()
  expect(actions.disconnectChatGptConnection).toHaveBeenCalledWith('grant')
  expect(screen.queryByRole('button', { name: 'Disconnect ChatGPT' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Connect ChatGPT' })).toBeEnabled()
})
