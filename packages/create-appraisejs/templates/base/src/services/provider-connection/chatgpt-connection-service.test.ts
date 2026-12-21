import { readdir } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import {
  setup,
  fixtureVault,
  createFixtureStore,
  jwks,
  signedIdToken,
  callbackFrom,
  authorize,
  completeSyntheticAuthorization,
  discovery,
} from '@/test/chatgpt-loopback'
import { createChatGptConnection } from './chatgpt-connection-service'
import type { ProviderSecretVault } from './provider-secret-vault'

describe.skipIf(process.platform === 'win32')('ChatGPT loopback sign-in', () => {
  it('reports an inaccessible local profile before creating a vault key', async () => {
    const create = vi.fn(fixtureVault.create)
    const { connection, store, fetchProvider, dispose } = await setup({ ...fixtureVault, create })
    try {
      vi.spyOn(store, 'getOrCreateHostId').mockRejectedValueOnce(new Error('private profile error'))
      expect(await connection.start()).toEqual({ state: 'storage-unavailable' })
      expect(create).not.toHaveBeenCalled()
      expect(fetchProvider).not.toHaveBeenCalled()
    } finally {
      await dispose()
    }
  })

  it('never attempts an item operation when the default Keychain cannot be opened', async () => {
    const create = vi.fn(fixtureVault.create)
    const read = vi.fn(fixtureVault.read)
    const checkDefaultKeychain = vi.fn().mockRejectedValue(new Error('private Keychain error'))
    const { connection, fetchProvider, dispose } = await setup({ ...fixtureVault, checkDefaultKeychain, create, read })
    try {
      expect(await connection.start()).toEqual({ state: 'storage-unavailable' })
      expect(checkDefaultKeychain).toHaveBeenCalledOnce()
      expect(create).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
      expect(fetchProvider).not.toHaveBeenCalled()
    } finally {
      await dispose()
    }
  })

  it('stops before browser consent on a denied key write, then reuses the key after recovery', async () => {
    const create = vi.fn(fixtureVault.create).mockRejectedValueOnce(new Error('private vault error'))
    const { connection, fetchProvider, store, dispose } = await setup({ ...fixtureVault, create })
    try {
      expect(await connection.start()).toEqual({ state: 'storage-unavailable' })
      expect(await connection.status()).toEqual({ state: 'storage-unavailable' })
      expect(await store.readSelected()).toBeUndefined()
      expect(await store.listRegistrations()).toEqual([])
      expect(fetchProvider).not.toHaveBeenCalled()
      expect((await connection.start()).state).toBe('awaiting-consent')
      await connection.cancel()
      expect((await connection.start()).state).toBe('awaiting-consent')
      expect(create).toHaveBeenCalledTimes(2)
    } finally {
      await dispose()
    }
  })

  it('rejects unrelated callbacks and saves the verified account once, across service restarts', async () => {
    const { connection, fetchProvider, directory, dispose } = await setup()
    try {
      const first = await connection.start(undefined, { titles: true, journeys: false })
      expect(await connection.start()).toEqual(first)
      const { parameters, callback } = callbackFrom(first)
      callback.searchParams.set('code', 'synthetic-code')
      callback.searchParams.set('client_id', 'oaiapp_synthetic')
      const invalid = new URL(callback)
      invalid.searchParams.set('state', 'unrelated')
      expect((await fetch(invalid)).status).toBe(400)
      expect(fetchProvider).not.toHaveBeenCalled()

      completeSyntheticAuthorization(fetchProvider, parameters.get('nonce')!)
      const response = await authorize(callback)
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('AppraiseJS is still finishing ChatGPT sign-in')
      await vi.waitFor(async () =>
        expect(await connection.status()).toMatchObject({
          state: 'connected',
          background: { titles: true, journeys: false },
        }),
      )
      expect(fetchProvider).toHaveBeenCalledTimes(2)
      expect(fetchProvider.mock.calls[0][0]).toBe('https://auth.openai.com/api/accounts/oauth/token')
      expect(fetchProvider.mock.calls[0][1]?.body).toContain('code=synthetic-code')
      expect(fetchProvider.mock.calls[1][0]).toBe('https://auth.openai.com/.well-known/jwks.json')

      const restarted = createChatGptConnection(createFixtureStore(directory), fetchProvider)
      const status = await restarted.status()
      expect(status).toMatchObject({ state: 'connected', background: { titles: false, journeys: false } })
      const profile = await restarted.readLookupProfile()
      const optedIn = await restarted.updateBackground(status.grantId!, status.background!.revision, {
        titles: false,
        journeys: true,
      })
      const scope = { targetProjectId: 'project', journeyId: 'journey' }
      restarted.background.onJourneyStart(status.grantId!, profile!.key)?.(scope)
      const permission = restarted.background.journey(scope, profile!.key)
      expect(permission?.signal.aborted).toBe(false)
      expect(restarted.background.journey({ ...scope, targetProjectId: 'other' }, profile!.key)).toBeUndefined()
      expect(restarted.background.journey(scope, 'other')).toBeUndefined()
      await restarted.updateBackground(status.grantId!, optedIn.background!.revision, {
        titles: false,
        journeys: false,
      })
      expect(permission?.signal.aborted).toBe(true)
      const stale = await restarted.updateBackground(status.grantId!, status.background!.revision, {
        titles: true,
        journeys: true,
      })
      expect(stale.background).toMatchObject({ titles: false, journeys: false })
      fetchProvider
        .mockResolvedValueOnce(discovery())
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
      expect(await restarted.disconnect(status.grantId!)).toEqual({ state: 'disconnected' })
      expect(fetchProvider.mock.calls[2][0]).toBe('https://auth.openai.com/.well-known/openid-configuration')
      expect(fetchProvider.mock.calls.slice(3)).toHaveLength(2)
      for (const [url, init] of fetchProvider.mock.calls.slice(3)) {
        expect(url).toBe('https://auth.openai.com/fixture-revoke')
        expect(init).toMatchObject({
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        })
        expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
          token: 'synthetic-refresh',
          token_type_hint: 'refresh_token',
          client_id: 'oaiapp_synthetic',
        })
      }
      expect(await connection.status()).toEqual({ state: 'disconnected' })
      const [saved] = await restarted.profiles()
      expect(saved.selected).toBe(false)
      expect(JSON.stringify(saved)).not.toContain('oaiapp_synthetic')
      const reauthorization = callbackFrom(await restarted.start(saved.key))
      expect(reauthorization.parameters.get('client_id')).toBe('oaiapp_synthetic')
      await restarted.cancel()
    } finally {
      await dispose()
    }
  })

  it.each(['key access', 'authenticated readback'] as const)(
    'reports sign-in is finishing and publishes no account if %s fails',
    async failingStage => {
      let releaseFailure!: () => void
      const blocked = new Promise<void>(resolve => {
        releaseFailure = resolve
      })
      let reachedFailure!: () => void
      const reached = new Promise<void>(resolve => {
        reachedFailure = resolve
      })
      async function fail() {
        reachedFailure()
        await blocked
        throw new Error('private helper detail, synthetic only')
      }
      let reads = 0
      const vault: ProviderSecretVault = {
        ...fixtureVault,
        async read(id) {
          reads += 1
          if (reads === (failingStage === 'key access' ? 2 : 3)) await fail()
          return fixtureVault.read(id)
        },
      }
      const { connection, store, directory, fetchProvider, dispose } = await setup(vault)
      try {
        const { parameters, callback } = callbackFrom(await connection.start())
        completeSyntheticAuthorization(fetchProvider, parameters.get('nonce')!)
        const response = await authorize(callback)
        expect(response.status).toBe(200)
        const message = await response.text()
        expect(message).toContain('AppraiseJS is still finishing ChatGPT sign-in')
        expect(message).toContain('Integrations → AI providers')
        expect(message).not.toMatch(/connected|synthetic-access|private helper detail/i)
        await reached
        expect(await connection.status()).toEqual({ state: 'verifying' })
        expect(await store.readSelected()).toBeUndefined()
        releaseFailure()
        await vi.waitFor(async () => expect(await connection.status()).toEqual({ state: 'storage-unavailable' }))
        expect(await store.listRegistrations()).toEqual([])
        expect(
          (await readdir(directory)).filter(file => /^(account-|registration-|selected-account)/.test(file)),
        ).toEqual([])
        const restarted = createChatGptConnection(createFixtureStore(directory, vault), fetchProvider)
        expect(await restarted.status()).toEqual({ state: 'disconnected' })
      } finally {
        releaseFailure()
        await dispose()
      }
    },
  )

  it('separates a cancelled sign-in from Disconnect, refuses a stale grant and reports unconfirmed revocation', async () => {
    const { connection, store, fetchProvider, dispose } = await setup()
    try {
      const { parameters, callback } = callbackFrom(await connection.start())
      completeSyntheticAuthorization(fetchProvider, parameters.get('nonce')!)
      await authorize(callback)
      await vi.waitFor(async () => expect((await connection.status()).state).toBe('connected'))
      const first = await connection.status()
      const record = (await store.readSelected())!
      const other = { ...record, subject: 'second' }
      await store.write(other)
      const latest = await store.write(record)
      await connection.disconnect(first.grantId!)
      expect(fetchProvider).toHaveBeenCalledTimes(2)
      expect((await connection.status()).grantId).toBe(latest)
      await connection.start('new', { titles: true, journeys: true })
      expect(await connection.cancel()).toMatchObject({
        state: 'connected',
        grantId: latest,
        background: { titles: false, journeys: false },
      })
      vi.spyOn(store, 'prepareEncryptionKey').mockRejectedValueOnce(new Error('fixture storage'))
      expect(await connection.start()).toMatchObject({ state: 'storage-unavailable', grantId: latest })
      vi.spyOn(store, 'disconnect').mockRejectedValueOnce(new Error('fixture cleanup'))
      expect(await connection.disconnect(latest)).toMatchObject({ state: 'disconnect-failed', grantId: latest })
      expect(await connection.readLookupProfile()).toBeUndefined()
      const [account] = (await connection.profiles()).filter(profile => profile.selected)
      const release = Promise.withResolvers<Response>()
      fetchProvider
        .mockResolvedValueOnce(discovery())
        .mockRejectedValueOnce(new Error('fixture outage'))
        .mockReturnValueOnce(release.promise)
      const clearing = connection.disconnect(latest)
      await vi.waitFor(() => expect(fetchProvider).toHaveBeenCalledTimes(5))
      expect(await connection.readLookupAccessToken(account!.key)).toBeUndefined()
      expect(await store.readSelected()).toBeUndefined()
      expect(await store.read(record.client_id, record.subject)).toEqual(record)
      release.resolve(new Response('not an empty success'))
      expect(await clearing).toEqual({ state: 'revocation-unconfirmed' })
      expect(await connection.status()).toEqual({ state: 'revocation-unconfirmed' })
      expect(await store.read(record.client_id, record.subject)).toBeUndefined()
      expect(await store.read(other.client_id, other.subject)).toEqual(other)
      expect(await store.listRegistrations()).toHaveLength(2)
    } finally {
      await dispose()
    }
  })

  it('keeps the remote warning if final cleanup fails after deleting local tokens', async () => {
    const { connection, store, fetchProvider, dispose } = await setup()
    try {
      const { parameters, callback } = callbackFrom(await connection.start())
      completeSyntheticAuthorization(fetchProvider, parameters.get('nonce')!)
      await authorize(callback)
      await vi.waitFor(async () => expect((await connection.status()).state).toBe('connected'))
      const { grantId } = await connection.status()
      const disconnect = store.disconnect.bind(store)
      vi.spyOn(store, 'disconnect').mockImplementationOnce(async (...args) => {
        await disconnect(...args)
        throw new Error('fixture directory sync')
      })
      fetchProvider.mockResolvedValueOnce(discovery()).mockResolvedValueOnce(new Response(null, { status: 400 }))
      expect(await connection.disconnect(grantId!)).toEqual({ state: 'revocation-unconfirmed' })
      expect(await connection.status()).toEqual({ state: 'revocation-unconfirmed' })
      expect(await store.readSelected()).toBeUndefined()
    } finally {
      await dispose()
    }
  })

  it('allows cancellation and reports provider denial without exchanging a code', async () => {
    const { connection, fetchProvider, dispose } = await setup()
    try {
      const first = await connection.start()
      if (first.state !== 'awaiting-consent') throw new Error('Expected consent')
      expect(await connection.cancel(first.attemptId)).toEqual({ state: 'disconnected' })
      const second = await connection.start()
      expect(second).not.toEqual(first)
      expect(await connection.cancel(first.attemptId)).toEqual(second)
      const { callback } = callbackFrom(second)
      callback.searchParams.set('error', 'access_denied')
      expect((await fetch(callback)).status).toBe(200)
      expect(await connection.status()).toEqual({ state: 'denied' })
      expect(fetchProvider).not.toHaveBeenCalled()
    } finally {
      await dispose()
    }
  })

  it('restarts an invalid grant with fresh proof and the newly issued client ID', async () => {
    const { connection, fetchProvider, dispose } = await setup()
    try {
      const first = callbackFrom(await connection.start())
      fetchProvider.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
      await authorize(first.callback)
      await vi.waitFor(async () => expect(await connection.status()).toEqual({ state: 'failed' }))

      const second = callbackFrom(await connection.start())
      expect(second.parameters.get('client_id')).toBe('oaiapp_synthetic')
      expect(second.parameters.get('state')).not.toBe(first.parameters.get('state'))
      expect(second.parameters.get('code_challenge')).not.toBe(first.parameters.get('code_challenge'))
      expect(fetchProvider).toHaveBeenCalledTimes(1)
    } finally {
      await dispose()
    }
  })

  it('requests consent again for a verified account without plan permission', async () => {
    const { connection, fetchProvider, dispose } = await setup()
    try {
      const { parameters, callback } = callbackFrom(await connection.start())
      fetchProvider
        .mockResolvedValueOnce(
          Response.json({
            id_token: signedIdToken(parameters.get('nonce')!),
            access_token: 'synthetic-access',
            refresh_token: 'synthetic-refresh',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'openid offline_access',
          }),
        )
        .mockResolvedValueOnce(Response.json(jwks))
      await authorize(callback)
      await vi.waitFor(async () =>
        expect(await connection.status()).toMatchObject({ state: 'plan-permission-required' }),
      )
      const retry = callbackFrom(await connection.start())
      expect(retry.parameters.get('client_id')).toBe('oaiapp_synthetic')
      expect(retry.parameters.get('prompt')).toBe('consent')
    } finally {
      await dispose()
    }
  })
})
