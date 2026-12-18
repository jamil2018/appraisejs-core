// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NativeProviderSettings, type NativeProviderStatus } from './native-provider-settings'

it.each([
  ['cursor', 'Grok Build'],
  ['claude-code', 'Claude Code'],
] as const)('shows preparation immediately, then browser handoff for %s', async (provider, name) => {
  vi.useFakeTimers()
  try {
    const pending = Promise.withResolvers<NativeProviderStatus>()
    const connect = vi.fn(() => pending.promise)
    const cancel = vi.fn().mockResolvedValue({ state: 'disconnected', message: 'Sign-in cancelled.' })
    const read = vi.fn().mockResolvedValue({ state: 'authorizing', attemptId: 'first' })
    render(
      <NativeProviderSettings<NativeProviderStatus>
        provider={provider}
        name={name}
        initialStatus={{ state: 'disconnected' }}
        description={{
          unavailable: 'Unavailable',
          disconnected: 'Disconnected',
          authorizing: 'Opening sign-in',
          connected: 'Connected',
          failed: 'Failed',
        }}
        setup={{ href: '/', label: 'Setup' }}
        read={read}
        connect={connect}
        cancel={cancel}
        disconnect={vi.fn()}
      />,
    )
    const button = screen.getByRole('button', { name: 'Connect ' + name })
    fireEvent.click(button)
    expect(button).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Preparing ' + name)
    await act(async () => pending.resolve({ state: 'authorizing', preparing: true, attemptId: 'first' }))
    expect(screen.getByRole('status')).toHaveTextContent('Preparing ' + name)
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(screen.getByRole('status')).toHaveTextContent('Opening sign-in')
    expect(connect).toHaveBeenCalledOnce()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }))
    })
    expect(cancel).toHaveBeenCalledWith('first')
    expect(screen.getByRole('status')).toHaveTextContent('Sign-in cancelled.')
    expect(screen.getByRole('button', { name: 'Connect ' + name })).toBeEnabled()
    await act(async () => vi.advanceTimersByTimeAsync(5000))
    expect(read).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
