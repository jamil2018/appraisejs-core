import { afterEach, expect, it, vi } from 'vitest'
import { grokFixture } from '@/test/grok-sdk-fixture'

afterEach(() => vi.unstubAllEnvs())

it('requires a deliberate billing choice and never falls through to ambient SDK credentials', async () => {
  vi.stubEnv('CURSOR_API_KEY', 'synthetic-user')
  vi.stubEnv('GROK_BUILD_API_KEY', 'synthetic-other')
  const { connection, login, me, list, create } = grokFixture()
  expect(await connection.status()).toEqual({ state: 'disconnected' })
  expect(await connection.modelOptions()).toBeUndefined()
  await connection.signIn('browser')
  await vi.waitFor(async () => expect(await connection.status()).toMatchObject({ state: 'connected', mode: 'browser' }))
  expect(login).toHaveBeenCalledWith(
    expect.objectContaining({ store: null, openBrowser: true, onLoginUrl: expect.any(Function) }),
  )
  const browser = await connection.bindJourney()
  await browser.run('hello', undefined, {}, undefined, undefined, () => {})
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      apiKey: 'synthetic-browser',
      tools: [],
      local: expect.objectContaining({ settingSources: [], fs: { empty: true } }),
    }),
  )
  expect(create.mock.calls[0]?.[0]).not.toHaveProperty('cloud')
  expect(me).toHaveBeenLastCalledWith({ apiKey: 'synthetic-browser' })
  expect(list).toHaveBeenCalledWith({ apiKey: 'synthetic-browser' })
  await connection.signOut()
  expect(await connection.signIn('api-key')).toMatchObject({ state: 'connected', mode: 'api-key' })
  const key = await connection.bindJourney()
  expect(key.identity.accountFingerprint).not.toBe(browser.identity.accountFingerprint)
  await key.modelOptions()
  expect(list).toHaveBeenLastCalledWith({ apiKey: 'synthetic-user' })
  vi.stubEnv('CURSOR_API_KEY', undefined)
  await expect(key.run('changed')).rejects.toThrow()
  expect(await connection.status()).toEqual({ state: 'disconnected' })
  expect(await connection.signIn('api-key')).toMatchObject({ state: 'failed' })
  expect(login).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledOnce()
})

it('ignores a cancelled browser completion and protects a newer attempt', async () => {
  const { connection, login } = grokFixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof login>>>()
  login.mockReturnValueOnce(pending.promise)
  const first = await connection.signIn('browser')
  await connection.cancel(first.attemptId!)
  const next = await connection.signIn('browser')
  await connection.cancel(first.attemptId!)
  expect(next.attemptId).not.toBe(first.attemptId)
  pending.resolve({ apiKey: 'late', apiKeyExpiresAtMs: Date.now() + 60_000 })
  await vi.waitFor(async () => expect(await connection.status()).toMatchObject({ state: 'connected' }))
})

it('reuses only a confirmed scoped checkpoint and rejects tools, mismatched streams and nonterminal output without replay', async () => {
  vi.stubEnv('CURSOR_API_KEY', 'synthetic-user')
  const { connection, send, output, create, resume, dispose } = grokFixture()
  await connection.signIn('api-key')
  const run = async (project: string, turn: string, previousTurn?: string) => {
    const sender = await connection.bindJourney({ project, model: 'fixture' })
    return sender.run('full', undefined, { managedWorkerModel: 'fixture' }, undefined, undefined, () => {}, {
      key: 'chat',
      turn,
      previousTurn,
      continuationPrompt: 'delta',
    })
  }
  await run('p', 'one')
  await run('p', 'two', 'one')
  await run('other', 'three', 'two')
  expect(send.mock.calls.map(([text]) => text.split('\n').at(-1))).toEqual(['full', 'delta', 'full'])
  expect(resume).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledTimes(2)
  output.tool = true
  await expect(run('p', 'four', 'two')).rejects.toThrow()
  output.tool = false
  output.runId = 'foreign'
  await expect(run('p', 'five', 'four')).rejects.toThrow()
  output.runId = 'run'
  output.status = 'error'
  await expect(run('p', 'six')).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(6)
  expect(dispose).toHaveBeenCalledTimes(6)
  await connection.signOut()
})

it('disposes on stop, suppresses late text and never treats unverified cleanup as proof', async () => {
  vi.stubEnv('CURSOR_API_KEY', 'synthetic-user')
  const { connection, send, dispose } = grokFixture()
  await connection.signIn('api-key')
  const sender = await connection.bindJourney()
  const stop = new AbortController()
  const delta = vi.fn(() => stop.abort())
  dispose.mockRejectedValueOnce(new Error('fixture'))
  await expect(sender.run('question', undefined, {}, stop.signal, undefined, delta)).rejects.toThrow()
  expect(delta).toHaveBeenCalledOnce()
  expect(sender.cleanupVerified()).toBe(false)
  await expect(sender.run('retry')).rejects.toThrow()
  expect(send).toHaveBeenCalledOnce()

  const early = await connection.bindJourney()
  const starting = new AbortController()
  send.mockImplementationOnce(async () => {
    starting.abort()
    throw starting.signal.reason
  })
  await expect(early.run('question', undefined, {}, starting.signal)).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(2)
  expect(dispose).toHaveBeenCalledTimes(2)
  expect(early.cleanupVerified()).toBe(false)
})
