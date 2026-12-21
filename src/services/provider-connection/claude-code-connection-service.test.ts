import { useClaudeFixtureHome } from '@/test/claude-fixture-home'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { type ClaudeCodeCli, type ClaudeCodeReply } from './claude-code-cli'
import { createClaudeCodeConnection } from './claude-code-connection-service'

beforeEach(async context => {
  await useClaudeFixtureHome(context)
})

function statusReply(email?: string) {
  return {
    exitCode: email ? 0 : 1,
    output: JSON.stringify({
      loggedIn: Boolean(email),
      email,
      authMethod: email ? 'claude.ai' : 'none',
      apiProvider: 'firstParty',
      subscriptionType: email ? 'pro' : null,
    }),
  }
}

describe('Claude Code connection', () => {
  it('lets the CLI own sign-in, restart recovery and sign-out', async () => {
    let email: string | undefined
    const login = Promise.withResolvers<ClaudeCodeReply>()
    const run = vi.fn<ClaudeCodeCli['run']>().mockImplementation(async command => {
      if (command === 'login') return login.promise
      if (command === 'status') return statusReply(email)
      email = undefined
      return { exitCode: 0, output: '' }
    })
    const resolveCli = vi.fn(async () => ({ run }))
    const connection = createClaudeCodeConnection(resolveCli)

    expect(await connection.status()).toEqual({ state: 'disconnected' })
    expect(await connection.signIn()).toEqual({ state: 'authorizing', preparing: true, attemptId: expect.any(String) })
    expect(await connection.signIn()).toEqual({ state: 'authorizing', preparing: true, attemptId: expect.any(String) })
    expect(run.mock.calls.filter(([command]) => command === 'login')).toHaveLength(1)
    expect(resolveCli).toHaveBeenCalledOnce()
    run.mock.calls.find(([command]) => command === 'login')?.[1]?.onLoginLaunch?.()
    expect(await connection.status()).toEqual({ state: 'authorizing', attemptId: expect.any(String) })

    email = 'fixture@example.test'
    login.resolve({ exitCode: 0, output: 'private CLI output' })
    await vi.waitFor(async () => expect(await connection.status()).toEqual({ state: 'connected' }))
    const restarted = createClaudeCodeConnection(resolveCli)
    expect(await restarted.status()).toEqual({ state: 'connected' })
    expect(await restarted.signOut()).toEqual({ state: 'disconnected' })
  })

  it('shares matching model lookups and caches them for the verified account and executable', async () => {
    let email = 'fixture@example.test'
    let digest = 'a'.repeat(64)
    const pending = Promise.withResolvers<ClaudeCodeReply>()
    const run = vi
      .fn<ClaudeCodeCli['run']>()
      .mockImplementation(async command =>
        command === 'status'
          ? statusReply(email)
          : command === 'models'
            ? pending.promise
            : { exitCode: 0, output: '' },
      )
    const connection = createClaudeCodeConnection(async () => ({ executableSha256: digest, run }))
    const bound = await connection.bindJourney()
    const first = bound.modelOptions()
    const second = connection.modelOptions()
    await vi.waitFor(() => expect(run.mock.calls.filter(([command]) => command === 'models')).toHaveLength(1))
    pending.resolve({
      exitCode: 0,
      output: JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'appraise-models',
          response: { models: [{ value: 'sonnet', displayName: 'Sonnet' }] },
        },
      }),
    })
    expect(await first).toEqual([{ value: 'sonnet', label: 'Sonnet' }])
    expect(await second).toEqual(await connection.modelOptions())
    expect(run.mock.calls.filter(([command]) => command === 'models')).toHaveLength(1)
    email = 'different@example.test'
    expect(await connection.modelOptions()).toEqual([{ value: 'sonnet', label: 'Sonnet' }])
    expect(run.mock.calls.filter(([command]) => command === 'models')).toHaveLength(2)
    digest = 'b'.repeat(64)
    expect(await connection.modelOptions()).toEqual([{ value: 'sonnet', label: 'Sonnet' }])
    expect(run.mock.calls.filter(([command]) => command === 'models')).toHaveLength(3)
  })

  it('rejects a lookup when the CLI account or sign-in revision changed', async () => {
    let email = 'fixture@example.test'
    const connection = createClaudeCodeConnection(async () => ({
      run: async command => (command === 'status' ? statusReply(email) : { exitCode: 0, output: '' }),
    }))
    const lookup = vi.fn()
    const bound = await connection.bindLookup()
    email = 'other@example.test'
    expect(await bound(lookup, new AbortController().signal)).toBeUndefined()
    expect(lookup).not.toHaveBeenCalled()

    const otherBound = await connection.bindLookup()
    email = ''
    expect(await connection.signOut()).toEqual({ state: 'disconnected' })
    email = 'other@example.test'
    expect(await otherBound(lookup, new AbortController().signal)).toBeUndefined()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('reports failed and unavailable status without returning raw CLI output', async () => {
    const unavailable = createClaudeCodeConnection(async () => undefined)
    expect(await unavailable.signIn()).toMatchObject({ state: 'unavailable' })

    const connection = createClaudeCodeConnection(async () => ({
      run: async () => ({ exitCode: 1, output: 'private failure details' }),
    }))
    expect(await connection.signIn()).toEqual({ state: 'authorizing', preparing: true, attemptId: expect.any(String) })
    await vi.waitFor(async () =>
      expect(await connection.status()).toEqual({
        state: 'failed',
        message: 'Claude Code could not complete sign-in.',
      }),
    )
  })

  it.each([
    { authMethod: 'api_key', apiProvider: 'firstParty', subscriptionType: null },
    { authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: null },
    { authMethod: 'claude.ai', apiProvider: 'bedrock', subscriptionType: 'pro' },
    { authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'api' },
    { authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro', apiKeySource: '/login managed key' },
    { authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY', orgId: 'fixture-org' },
    { authMethod: 'oauth_token', apiProvider: 'firstParty', orgId: 'fixture-org' },
    { authMethod: 'api_key_helper', apiProvider: 'firstParty', orgId: 'fixture-org' },
  ])('keeps an unverified sign-in from starting a lookup', async auth => {
    const run = vi.fn<ClaudeCodeCli['run']>().mockResolvedValue({
      exitCode: 0,
      output: JSON.stringify({ loggedIn: true, email: 'fixture@example.test', ...auth }),
    })
    const connection = createClaudeCodeConnection(async () => ({ run }))
    expect(await connection.status()).toMatchObject({ state: 'failed' })
    await expect(connection.bindLookup()).rejects.toThrow('Connect Claude Code')
    expect(run.mock.calls.every(([command]) => command === 'status')).toBe(true)
  })

  it.each([undefined, null, '   '])(
    'requires a user identity even when the organization and plan are known',
    async email => {
      const active = JSON.parse(statusReply('fixture@example.test').output)
      const output = JSON.stringify({ ...active, email, orgId: 'shared-fixture-org' })
      const connection = createClaudeCodeConnection(async () => ({ run: async () => ({ exitCode: 0, output }) }))
      expect(await connection.status()).toMatchObject({ state: 'failed' })
      await expect(connection.bindLookup()).rejects.toThrow('Connect Claude Code')
    },
  )
})

it('avoids duplicate warm Chat status probes but checks the current Claude account before each write', async () => {
  let email = 'first@example.test'
  const run = vi.fn<ClaudeCodeCli['run']>(async command =>
    command === 'status' ? statusReply(email) : { exitCode: 0, output: '' },
  )
  const connection = createClaudeCodeConnection(async () => ({ executableSha256: 'a'.repeat(64), run }))
  const send = async () =>
    (await connection.bindJourney(true)).run('hello', undefined, {}, undefined, undefined, vi.fn())
  await send()
  await send()
  expect(run.mock.calls.map(([cmd]) => cmd)).toEqual(['status', 'status', 'journey', 'status', 'journey'])
  email = 'second@example.test'
  await expect(send()).rejects.toThrow('Connect Claude Code')
  expect(run.mock.calls.filter(([cmd]) => cmd === 'journey')).toHaveLength(2)
})

it('prepares only ordinary Chat image bytes and uses them after the final account check', async () => {
  let email = 'first@example.test'
  const calls: string[] = []
  const dispose = vi.fn(async () => {
    calls.push('dispose')
  })
  const preparedRun = vi.fn(async () => {
    calls.push('prepared reply')
    return { exitCode: 0, output: 'ready' }
  })
  const run = vi.fn<ClaudeCodeCli['run']>(async command => {
    calls.push(command)
    return command === 'status' ? statusReply(email) : { exitCode: 0, output: '' }
  })
  const prepareChat = vi.fn(async () => {
    calls.push('prepare image')
    return { run: preparedRun, dispose }
  })
  const connection = createClaudeCodeConnection(async () => ({
    executableSha256: 'a'.repeat(64),
    run,
    prepareChat,
  }))
  const sender = await connection.bindJourney(true)
  expect(calls).toEqual(['prepare image', 'status'])
  await sender.run('hello', undefined, {}, undefined, undefined, vi.fn())
  expect(calls).toEqual(['prepare image', 'status', 'status', 'prepared reply', 'dispose'])
  expect(run.mock.calls.some(([command]) => command === 'journey')).toBe(false)

  email = 'different@example.test'
  const changed = await connection.bindJourney(true)
  await expect(changed.run('hello', undefined, {}, undefined, undefined, vi.fn())).rejects.toThrow(
    'Connect Claude Code',
  )
  expect(preparedRun).toHaveBeenCalledTimes(1)
  expect(dispose).toHaveBeenCalledTimes(2)
  await connection.bindJourney()
  expect(prepareChat).toHaveBeenCalledTimes(2)
})

it('overlaps image staging with account verification and disposes an unauthorised image', async () => {
  const status = Promise.withResolvers<ClaudeCodeReply>()
  const prepared = Promise.withResolvers<NonNullable<Awaited<ReturnType<NonNullable<ClaudeCodeCli['prepareChat']>>>>>()
  const dispose = vi.fn(async () => undefined)
  const run = vi.fn<ClaudeCodeCli['run']>(async command =>
    command === 'status' ? status.promise : { exitCode: 0, output: '' },
  )
  const prepareChat = vi.fn(() => prepared.promise)
  const connection = createClaudeCodeConnection(async () => ({ executableSha256: 'a'.repeat(64), run, prepareChat }))
  const binding = connection.bindJourney(true)
  await vi.waitFor(() => expect(run).toHaveBeenCalledWith('status', { signal: undefined }))
  expect(prepareChat).toHaveBeenCalledOnce()
  prepared.resolve({ run: async () => ({ exitCode: 0, output: '' }), dispose })
  status.resolve({ exitCode: 0, output: JSON.stringify({ loggedIn: false }) })
  await expect(binding).rejects.toThrow('Connect Claude Code')
  expect(dispose).toHaveBeenCalledOnce()
})

it('reuses picker verification for binding and disposes unused Chat preparation immediately', async () => {
  const dispose = vi.fn(async () => {})
  const run = vi.fn<ClaudeCodeCli['run']>(async command =>
    command === 'status' ? statusReply('first@example.test') : { exitCode: 0, output: '' },
  )
  const connection = createClaudeCodeConnection(async () => ({
    executableSha256: 'a'.repeat(64),
    run,
    prepareChat: async () => ({ dispose, run: async () => ({ exitCode: 0, output: '' }) }),
  }))
  await connection.modelOptions()
  const unused = await connection.bindJourney(true)
  await unused.dispose()
  await unused.dispose()
  expect(dispose).toHaveBeenCalledOnce()
  expect(run.mock.calls.filter(([cmd]) => cmd === 'status')).toHaveLength(1)
  await (await connection.bindJourney(true)).run('hello')
  expect(run.mock.calls.filter(([cmd]) => cmd === 'status')).toHaveLength(2)
})

it('checks the account on the prepared image and still hashes the current runtime before dispatch', async () => {
  let email = 'first@example.test'
  const status = vi.fn(async () => statusReply(email))
  const preparedRun = vi.fn(async () => ({ exitCode: 0, output: 'ready' }))
  const dispose = vi.fn(async () => {})
  const run = vi.fn<ClaudeCodeCli['run']>(async command =>
    command === 'status' ? statusReply('first@example.test') : { exitCode: 0, output: '' },
  )
  const resolveCli = vi.fn(async () => ({
    executableSha256: 'a'.repeat(64),
    run,
    prepareChat: async () => ({ status, run: preparedRun, dispose }),
  }))
  const connection = createClaudeCodeConnection(resolveCli)
  await connection.modelOptions()
  await (await connection.bindJourney(true)).run('first', undefined, {}, undefined, undefined, vi.fn())
  expect(status).toHaveBeenCalledOnce()
  expect(preparedRun).toHaveBeenCalledOnce()
  expect(run.mock.calls.filter(([command]) => command === 'status')).toHaveLength(1)
  expect(resolveCli).toHaveBeenCalledTimes(3)

  email = 'different@example.test'
  await expect(
    (await connection.bindJourney(true)).run('second', undefined, {}, undefined, undefined, vi.fn()),
  ).rejects.toThrow('Connect Claude Code')
  expect(preparedRun).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledTimes(2)
})

it('prepares one idle Chat image, claims it once, and still verifies the live account at dispatch', async () => {
  let email = 'first@example.test'
  const preparedRun = vi.fn(async () => ({ exitCode: 0, output: 'ready' }))
  const dispose = vi.fn(async () => undefined)
  const prepareChat = vi.fn(async () => ({ run: preparedRun, dispose }))
  const run = vi.fn<ClaudeCodeCli['run']>(async command =>
    command === 'status' ? statusReply(email) : { exitCode: 0, output: '' },
  )
  const connection = createClaudeCodeConnection(async () => ({ executableSha256: 'a'.repeat(64), run, prepareChat }))
  await connection.prepareChat()
  await connection.prepareChat()
  expect(prepareChat).toHaveBeenCalledOnce()
  await (await connection.bindJourney(true)).run('first', undefined, {}, undefined, undefined, vi.fn())
  expect(preparedRun).toHaveBeenCalledOnce()
  expect(run.mock.calls.filter(([command]) => command === 'status')).toHaveLength(2)

  await connection.prepareChat()
  expect(prepareChat).toHaveBeenCalledTimes(2)
  email = 'second@example.test'
  await expect(
    (await connection.bindJourney(true)).run('second', undefined, {}, undefined, undefined, vi.fn()),
  ).rejects.toThrow('Connect Claude Code')
  expect(preparedRun).toHaveBeenCalledOnce()
  // Both consumed copies and the replenished spare are released on mismatch.
  expect(prepareChat).toHaveBeenCalledTimes(3)
  expect(dispose).toHaveBeenCalledTimes(3)
})

it('releases an unused background image and prevents a late probe from restoring readiness', async () => {
  const status = Promise.withResolvers<ClaudeCodeReply>()
  const dispose = vi.fn(async () => undefined)
  const prepareChat = vi.fn(async () => ({ run: async () => ({ exitCode: 0, output: '' }), dispose }))
  const run = vi.fn<ClaudeCodeCli['run']>(async command =>
    command === 'status' ? status.promise : { exitCode: 0, output: '' },
  )
  const connection = createClaudeCodeConnection(async () => ({ executableSha256: 'a'.repeat(64), run, prepareChat }))
  const warming = connection.prepareChat()
  await vi.waitFor(() => expect(run).toHaveBeenCalledWith('status', { signal: undefined }))
  connection.releaseChat()
  status.resolve(statusReply('first@example.test'))
  await warming
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  await connection.bindJourney(true)
  expect(run.mock.calls.filter(([command]) => command === 'status')).toHaveLength(2)
  expect(prepareChat).toHaveBeenCalledTimes(2)
})

it('refreshes background identity within two minutes and discards the old idle image after an account change', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    let email = 'first@example.test'
    const disposed = vi.fn(async () => undefined)
    const prepareChat = vi.fn(async () => ({ run: async () => ({ exitCode: 0, output: '' }), dispose: disposed }))
    const run = vi.fn<ClaudeCodeCli['run']>(async command =>
      command === 'status' ? statusReply(email) : { exitCode: 0, output: '' },
    )
    const connection = createClaudeCodeConnection(async () => ({ executableSha256: 'a'.repeat(64), run, prepareChat }))
    await connection.prepareChat()
    const firstStatusCount = run.mock.calls.filter(([command]) => command === 'status').length
    email = 'second@example.test'
    vi.setSystemTime(Date.now() + 61_000)
    await connection.prepareChat()
    expect(run.mock.calls.filter(([command]) => command === 'status')).toHaveLength(firstStatusCount + 1)
    expect(disposed).toHaveBeenCalledTimes(2)
    expect(prepareChat).toHaveBeenCalledTimes(2)
    connection.releaseChat()
  } finally {
    vi.useRealTimers()
  }
})

it('checks standby bytes during binding, reserves one replacement and rejects an upgraded runtime before sending', async () => {
  let digest = 'a'.repeat(64)
  const beginStatusVerification = vi.fn()
  const run = vi.fn(async () => statusReply('first@example.test'))
  const status = vi.fn(async () => statusReply('first@example.test'))
  const reply = vi.fn(async () => ({ exitCode: 0, output: 'answer' }))
  const dispose = vi.fn(async () => {})
  const prepareChat = vi.fn(async () => ({ status, beginStatusVerification, run: reply, dispose }))
  const resolve = vi.fn(async () => ({ executableSha256: digest, run, prepareChat }))
  const connection = createClaudeCodeConnection(resolve)
  await connection.prepareChat()
  const binding = await connection.bindJourney(true)
  expect(resolve).toHaveBeenCalledOnce()
  expect(beginStatusVerification).toHaveBeenCalledOnce()
  expect(prepareChat).toHaveBeenCalledTimes(2)
  expect(prepareChat).toHaveBeenLastCalledWith(true)
  expect(status).not.toHaveBeenCalled()
  digest = 'b'.repeat(64)
  await expect(binding.run('private')).rejects.toThrow('Connect Claude Code')
  expect(status).toHaveBeenCalledOnce()
  expect(reply).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledTimes(2)
})

it('retires pending replenishment when Chat closes and never issues a speculative account command', async () => {
  const dispose = vi.fn(async () => {})
  const status = vi.fn(async () => statusReply('first@example.test'))
  const image = { status, run: vi.fn(async () => ({ exitCode: 0, output: 'ok' })), dispose }
  const replacement = Promise.withResolvers<typeof image>()
  const prepareChat = vi
    .fn(async () => image)
    .mockResolvedValueOnce(image)
    .mockImplementationOnce(() => replacement.promise)
  const connection = createClaudeCodeConnection(async () => ({
    executableSha256: 'a'.repeat(64),
    run: status,
    prepareChat,
  }))
  await connection.prepareChat()
  const binding = await connection.bindJourney(true)
  await binding.dispose()
  connection.releaseChat()
  replacement.resolve(image)
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2))
  expect(status).toHaveBeenCalledOnce()
  expect(image.run).not.toHaveBeenCalled()
  expect(prepareChat).toHaveBeenCalledTimes(2)
})

it('starts new standby preparation when Chat reopens before the previous refresh completes', async () => {
  const late = Promise.withResolvers<ClaudeCodeReply>()
  const run = vi.fn(async () => statusReply('active@example.test')).mockImplementationOnce(() => late.promise)
  const dispose = vi.fn(async () => {})
  const prepareChat = vi.fn(async () => ({ run, dispose }))
  const connection = createClaudeCodeConnection(async () => ({ executableSha256: 'a'.repeat(64), run, prepareChat }))
  const old = connection.prepareChat()
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
  connection.releaseChat()
  await connection.prepareChat()
  expect(prepareChat).toHaveBeenCalledTimes(2)
  late.resolve(statusReply('stale@example.test'))
  await old
  expect(dispose).toHaveBeenCalledOnce()
  await (await connection.bindJourney(true)).run('active')
  connection.releaseChat()
})

it('aborts only the displayed Claude login and ignores a late result after retry', async () => {
  const first = Promise.withResolvers<ClaudeCodeReply>()
  const second = Promise.withResolvers<ClaudeCodeReply>()
  const run = vi
    .fn<ClaudeCodeCli['run']>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue(statusReply('test@example.test'))
  const connection = createClaudeCodeConnection(async () => ({ run }))
  const original = await connection.signIn()
  expect(original.attemptId).toBeTruthy()
  expect((await connection.cancel(original.attemptId!)).state).toBe('disconnected')
  expect(run.mock.calls[0][1]?.signal?.aborted).toBe(true)
  const retry = await connection.signIn()
  expect(retry.attemptId).not.toEqual(original.attemptId)
  first.reject(new Error('cancelled'))
  expect(await connection.cancel(original.attemptId!)).toEqual(retry)
  expect(await connection.status()).toEqual(retry)
  expect(run.mock.calls[1][1]?.signal?.aborted).toBe(false)
  second.resolve({ exitCode: 0, output: '' })
  await vi.waitFor(async () => expect((await connection.status()).state).toBe('connected'))
  expect((await connection.cancel(retry.attemptId!)).state).toBe('connected')
  expect(run.mock.calls.some(([cmd]) => cmd === 'logout')).toBe(false)
})

const consoleAuth = {
  loggedIn: true,
  apiProvider: 'firstParty',
  authMethod: 'api_key',
  apiKeySource: '/login managed key',
  email: 'fixture@example.test',
  orgId: 'fixture-org',
  subscriptionType: null,
}

it.each([
  { ...consoleAuth, email: null },
  { ...consoleAuth, orgId: null },
  { ...consoleAuth, apiKeySource: 'ANTHROPIC_API_KEY' },
  { ...consoleAuth, authMethod: 'oauth_token' },
  { ...consoleAuth, apiKeySource: undefined, authMethod: 'claude.ai', subscriptionType: 'pro' },
])('refuses ambiguous or mismatched Console login and never falls back after restart', async auth => {
  const run = vi.fn<ClaudeCodeCli['run']>(async command => ({
    exitCode: 0,
    output: command === 'status' ? JSON.stringify(auth) : '',
  }))
  const resolve = async () => ({ executableSha256: 'a'.repeat(64), run })
  const connection = createClaudeCodeConnection(resolve)
  await connection.signIn('console')
  await vi.waitFor(async () =>
    expect(await connection.status()).toMatchObject({ state: 'failed', requiresDisconnect: true }),
  )
  const restarted = createClaudeCodeConnection(resolve)
  await expect(restarted.bindJourney()).rejects.toThrow('Connect Claude Code')
  await expect(restarted.modelOptions()).resolves.toBeUndefined()
  expect(run.mock.calls.filter(([cmd]) => cmd !== 'status').map(([cmd]) => cmd)).toEqual(['login'])
})

it('binds Console billing across restart and rejects account drift, changed method and failed logout', async () => {
  let auth: object = consoleAuth
  const run = vi.fn<ClaudeCodeCli['run']>(async command => ({
    exitCode: 0,
    output: command === 'status' ? JSON.stringify(auth) : '',
  }))
  const resolve = async () => ({ executableSha256: 'a'.repeat(64), run })
  const connection = createClaudeCodeConnection(resolve)
  expect(await connection.status()).toMatchObject({ state: 'failed', requiresDisconnect: true })
  await connection.signIn('console')
  await vi.waitFor(async () => expect(await connection.status()).toMatchObject({ state: 'connected' }))
  const restarted = createClaudeCodeConnection(resolve)
  await restarted.prepareChat()
  const chat = await restarted.bindJourney(true)
  const journey = await restarted.bindJourney()
  const lookup = await restarted.bindLookup()
  const send = vi.fn()
  auth = { ...consoleAuth, orgId: 'changed' }
  await expect(chat.modelOptions()).resolves.toBeUndefined()
  await expect(lookup(send, new AbortController().signal)).resolves.toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  await expect(journey.run('private')).rejects.toThrow('Connect Claude Code')
  auth = { ...consoleAuth, authMethod: 'claude.ai', apiKeySource: undefined, subscriptionType: 'pro' }
  await expect(chat.run('private')).rejects.toThrow('Connect Claude Code')
  auth = consoleAuth
  expect(await restarted.signOut()).toMatchObject({ state: 'failed', requiresDisconnect: true })
  const afterLogout = createClaudeCodeConnection(resolve)
  await expect(afterLogout.bindJourney()).rejects.toThrow('Connect Claude Code')
  expect(run.mock.calls.filter(([cmd]) => cmd !== 'status').map(([cmd]) => cmd)).toEqual(['login', 'logout'])
})
