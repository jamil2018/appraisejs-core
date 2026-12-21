// @vitest-environment jsdom
import { setTimeout, clearTimeout } from 'node:timers'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { authorize, callbackFrom, completeSyntheticAuthorization, discovery, setup } from '@/test/chatgpt-loopback'

vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  invalidateManagedJourneyProviderChoices: vi.fn(),
}))

it.skipIf(process.platform === 'win32')(
  'connects from AI providers, revokes an option and ends the renewable session',
  async () => {
    const { connection, fetchProvider, store, dispose } = await setup()
    // Use Node's timer handles and typed-array realm for the loopback server and crypto.
    vi.stubGlobal('setTimeout', setTimeout)
    vi.stubGlobal('clearTimeout', clearTimeout)
    vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const service = '@/services/provider-connection/chatgpt-connection-service'
    vi.doMock(service, async () => ({
      ...(await vi.importActual<typeof import('@/services/provider-connection/chatgpt-connection-service')>(service)),
      chatGptConnection: connection,
    }))
    try {
      const { ChatGptSettings } = await import('./chatgpt-settings')
      const { readChatGptConnection } = await import('@/actions/provider-connection/chatgpt-actions')
      render(<ChatGptSettings initialStatus={await readChatGptConnection()} profiles={[]} />)
      const titles = () => screen.getByRole('checkbox', { name: /suggest a chat title/i })
      expect(titles()).not.toBeChecked()
      fireEvent.click(titles())
      fireEvent.click(screen.getByRole('button', { name: 'Connect ChatGPT' }))
      const link = await screen.findByRole('link', { name: /continue with chatgpt/i })
      const { parameters, callback } = callbackFrom({
        state: 'awaiting-consent',
        authorizationUrl: link.getAttribute('href')!,
      })
      expect(callback.hostname).toBe('127.0.0.1')
      completeSyntheticAuthorization(fetchProvider, parameters.get('nonce')!)
      await authorize(callback)
      await screen.findByRole('button', { name: 'Disconnect ChatGPT' }, { timeout: 4500 })
      expect(titles()).toBeChecked()
      expect(screen.getByRole('checkbox', { name: /continue new/i })).not.toBeChecked()
      const profile = (await connection.readLookupProfile())!
      const permit = connection.background.titleSignal(profile.grantId, profile.key)
      fireEvent.click(titles())
      await waitFor(() => expect(titles()).not.toBeChecked())
      expect(permit?.aborted).toBe(true)
      fetchProvider.mockResolvedValueOnce(discovery()).mockResolvedValueOnce(new Response(null, { status: 200 }))
      const disconnect = screen.getByRole('button', { name: 'Disconnect ChatGPT' })
      await waitFor(() => expect(disconnect).toBeEnabled())
      fireEvent.click(disconnect)
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
      await screen.findByRole('button', { name: 'Connect ChatGPT' })
      expect(fetchProvider).toHaveBeenLastCalledWith(
        'https://auth.openai.com/fixture-revoke',
        expect.objectContaining({ method: 'POST' }),
      )
      expect(await readChatGptConnection()).toEqual({ state: 'disconnected' })
      expect(await store.readSelected()).toBeUndefined()
    } finally {
      vi.doUnmock(service)
      open.mockRestore()
      await dispose()
      vi.unstubAllGlobals()
    }
  },
  12000,
)
