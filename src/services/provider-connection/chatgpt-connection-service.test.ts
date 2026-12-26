import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { createChatGptConnection } from './chatgpt-connection-service'
import { createChatGptCredentialStore } from './chatgpt-credential-store'
import { createWindowsPrivateDirectory } from '@/lib/windows/private-storage'
import type { ProviderSecretVault } from './provider-secret-vault'

const secrets = new Map<string, Buffer>()
const fixtureVault: ProviderSecretVault = {
  async read(id) {
    const secret = secrets.get(id)
    return secret && Buffer.from(secret)
  },
  async create(id, secret) {
    if (secrets.has(id)) throw new Error('existing key')
    secrets.set(id, Buffer.from(secret))
  },
  async remove(id) {
    secrets.delete(id)
  },
}

function createFixtureStore(directory: string, vault: ProviderSecretVault = fixtureVault) {
  return createChatGptCredentialStore(directory, vault)
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'RS256', use: 'sig' }] }

function signedIdToken(nonce: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ alg: 'RS256', kid: 'synthetic' })
  const iat = Math.floor(Date.now() / 1000)
  const payload = encode({
    iss: 'https://auth.openai.com',
    aud: 'oaiapp_synthetic',
    iat,
    exp: iat + 3600,
    nonce,
    sub: 'synthetic-subject',
  })
  const body = `${header}.${payload}`
  return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`
}

async function setup(vault: ProviderSecretVault = fixtureVault) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-oauth-test-'))
  const directory = process.platform === 'win32' ? path.join(root, 'owned') : root
  if (directory !== root) createWindowsPrivateDirectory(directory)
  const store = createFixtureStore(directory, vault)
  const fetchProvider = vi.fn<typeof fetch>()
  const connection = createChatGptConnection(store, fetchProvider)
  const dispose = async () => {
    await connection.cancel()
    await rm(root, { recursive: true, force: true })
  }
  return { directory, store, connection, fetchProvider, dispose }
}

function completeSyntheticAuthorization(fetchProvider: ReturnType<typeof vi.fn<typeof fetch>>, nonce: string) {
  fetchProvider
    .mockResolvedValueOnce(
      Response.json({
        id_token: signedIdToken(nonce),
        access_token: 'synthetic-access',
        refresh_token: 'synthetic-refresh',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid offline_access resource.invoke chatgpt.tokens.use.direct',
      }),
    )
    .mockResolvedValueOnce(Response.json(jwks))
}

function callbackFrom(authorization: { state: string } | { state: 'awaiting-consent'; authorizationUrl: string }) {
  if (!('authorizationUrl' in authorization)) throw new Error('expected pending local authorization')
  const parameters = new URL(authorization.authorizationUrl).searchParams
  const callback = new URL(parameters.get('redirect_uri')!)
  callback.searchParams.set('state', parameters.get('state')!)
  return { parameters, callback }
}

function authorize(callback: URL) {
  callback.searchParams.set('code', 'synthetic-code')
  callback.searchParams.set('client_id', 'oaiapp_synthetic')
  return fetch(callback)
}

describe('ChatGPT loopback sign-in', () => {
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
      const first = await connection.start()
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
      await vi.waitFor(async () => expect(await connection.status()).toEqual({ state: 'connected' }))
      expect(fetchProvider).toHaveBeenCalledTimes(2)
      expect(fetchProvider.mock.calls[0][0]).toBe('https://auth.openai.com/api/accounts/oauth/token')
      expect(fetchProvider.mock.calls[0][1]?.body).toContain('code=synthetic-code')
      expect(fetchProvider.mock.calls[1][0]).toBe('https://auth.openai.com/.well-known/jwks.json')

      const restarted = createChatGptConnection(createFixtureStore(directory), fetchProvider)
      expect(await restarted.status()).toEqual({ state: 'connected' })
      expect(await restarted.disconnect()).toEqual({ state: 'disconnected' })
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
      await vi.waitFor(async () => expect(await connection.status()).toEqual({ state: 'plan-permission-required' }))
      const retry = callbackFrom(await connection.start())
      expect(retry.parameters.get('client_id')).toBe('oaiapp_synthetic')
      expect(retry.parameters.get('prompt')).toBe('consent')
    } finally {
      await dispose()
    }
  })
})

describe('ChatGPT sign-in renewal', () => {
  const minute = 60_000
  const renewed = (extra: object = {}) =>
    Response.json({
      access_token: 'renewed-access',
      refresh_token: 'renewed-refresh',
      token_type: 'Bearer',
      expires_in: 3600,
      ...extra,
    })

  async function signedIn() {
    vi.useFakeTimers({ toFake: ['Date'] })
    const context = await setup()
    const { parameters, callback } = callbackFrom(await context.connection.start())
    completeSyntheticAuthorization(context.fetchProvider, parameters.get('nonce')!)
    await authorize(callback)
    await vi.waitFor(async () => expect((await context.connection.status()).state).toBe('connected'))
    context.fetchProvider.mockReset()
    const profile = (await context.connection.readLookupProfile())!
    const pass = (minutes: number) => vi.setSystemTime(Date.now() + minutes * minute)
    const dispose = async () => {
      vi.useRealTimers()
      await context.dispose()
    }
    return { ...context, profile, pass, dispose }
  }

  it('renews once near expiry and keeps running requests on their own access', async () => {
    const { connection, fetchProvider, store, profile, pass, dispose } = await signedIn()
    try {
      const held = await connection.readLookupAccessToken(profile.key)
      expect(held).toBe('synthetic-access')
      const generation = connection.generation
      pass(45)
      await connection.readLookupProfile()
      expect(fetchProvider).not.toHaveBeenCalled()

      pass(6)
      fetchProvider.mockResolvedValueOnce(Response.json(jwks)).mockResolvedValueOnce(renewed())
      const [first, second] = await Promise.all([connection.readLookupProfile(), connection.readLookupProfile()])
      expect([first?.key, second?.key]).toEqual([profile.key, profile.key])
      expect(fetchProvider).toHaveBeenCalledTimes(2)
      const [url, request] = fetchProvider.mock.calls[1]
      expect(url).toBe('https://auth.openai.com/api/accounts/oauth/token')
      expect(Object.fromEntries(new URLSearchParams(String(request?.body)))).toEqual({
        grant_type: 'refresh_token',
        client_id: 'oaiapp_synthetic',
        refresh_token: 'synthetic-refresh',
        resource: 'https://api.openai.com/v1',
      })
      expect(await store.readSelected()).toMatchObject({
        access_token: 'renewed-access',
        refresh_token: 'renewed-refresh',
        subject: 'synthetic-subject',
      })
      expect(await connection.readLookupAccessToken(profile.key)).toBe('renewed-access')
      expect(await connection.readLookupAccessToken(profile.key, held)).toBe(held)
      expect(connection.generation).toBe(generation)

      // The old access ends at its own expiry.
      pass(10)
      expect(await connection.readLookupAccessToken(profile.key, held)).not.toBe(held)
      await connection.disconnect()
      expect(await connection.readLookupAccessToken(profile.key, 'renewed-access')).toBeUndefined()
    } finally {
      await dispose()
    }
  })

  it('renews after expiry, and asks for sign-in once when the saved renewal is unusable', async () => {
    const { connection, fetchProvider, pass, dispose } = await signedIn()
    try {
      pass(24 * 60)
      fetchProvider.mockResolvedValueOnce(Response.json(jwks)).mockResolvedValueOnce(renewed())
      expect((await connection.status()).state).toBe('connected')
      pass(24 * 60)
      fetchProvider
        .mockResolvedValueOnce(Response.json(jwks))
        .mockResolvedValueOnce(Response.json({ error: { code: 'refresh_token_expired' } }, { status: 401 }))
      expect((await connection.status()).state).toBe('expired')
      pass(5)
      expect((await connection.status()).state).toBe('expired')
      expect(fetchProvider).toHaveBeenCalledTimes(4)
    } finally {
      await dispose()
    }
  })

  it('keeps valid access through a provider failure and retries later', async () => {
    const { connection, fetchProvider, store, pass, dispose } = await signedIn()
    try {
      pass(52)
      fetchProvider.mockRejectedValueOnce(new Error('offline'))
      expect((await connection.status()).state).toBe('connected')
      expect((await connection.status()).state).toBe('connected')
      expect(fetchProvider).toHaveBeenCalledOnce()
      pass(1)
      fetchProvider.mockResolvedValueOnce(Response.json(jwks)).mockResolvedValueOnce(renewed())
      await connection.status()
      expect((await store.readSelected())?.access_token).toBe('renewed-access')
    } finally {
      await dispose()
    }
  })

  it('rejects a renewal that names another account', async () => {
    const { connection, fetchProvider, store, pass, dispose } = await signedIn()
    try {
      pass(52)
      const [header, payload] = signedIdToken('n').split('.')
      const claims = { ...JSON.parse(Buffer.from(payload, 'base64url').toString()), sub: 'someone-else' }
      const body = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
      const id_token = `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`
      fetchProvider.mockResolvedValueOnce(Response.json(jwks)).mockResolvedValueOnce(renewed({ id_token }))
      await connection.status()
      expect(await store.readSelected()).toMatchObject({
        access_token: 'synthetic-access',
        subject: 'synthetic-subject',
      })
    } finally {
      await dispose()
    }
  })

  it('uses another process’s renewal, and cannot restore a disconnected account', async () => {
    const { connection, store, pass, dispose } = await signedIn()
    try {
      const previous = (await store.readSelected())!
      pass(1)
      const latest = { ...previous, access_token: 'other', refresh_token: 'other', saved_at: new Date().toISOString() }
      await store.write(latest)
      const exchange = vi.fn()
      expect(await store.renew(previous, exchange)).toEqual(latest)
      await connection.disconnect()
      expect(await store.renew(latest, exchange)).toBeUndefined()
      expect(exchange).not.toHaveBeenCalled()
      expect(await store.readSelected()).toBeUndefined()
    } finally {
      await dispose()
    }
  })
})
