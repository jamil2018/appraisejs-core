import { expect, it, vi } from 'vitest'

const { runJourney, runModels } = vi.hoisted(() => ({ runJourney: vi.fn(), runModels: vi.fn() }))
vi.mock('./cursor-acp', () => ({ requestCursorJourney: runJourney, requestCursorModelOptions: runModels }))

import type { CursorCli } from './cursor-cli'
import { createCursorConnection } from './cursor-connection-service'

vi.mock('./cursor-chat-transport', () => ({
  createCursorChatTransport: () => ({
    discover: (cli: CursorCli) => cli.lookup(runModels, AbortSignal.timeout(1000)),
    reusable: () => false,
    clear: async () => {},
  }),
}))

function cli(bundleSha256: string, userId = 123, status = 'authenticated') {
  return {
    bundleSha256,
    auth: vi.fn().mockResolvedValue({
      exitCode: 0,
      output: JSON.stringify({
        status,
        isAuthenticated: true,
        hasAccessToken: true,
        hasRefreshToken: true,
        userInfo: { userId },
      }),
    }),
    lookup: vi.fn().mockResolvedValue('{"status":"ok"}'),
  } satisfies CursorCli
}

it.each([
  ['TEST_SCENARIO_DESIGNER', 300_000],
  ['AUTOMATOR', 180_000],
  [undefined, 180_000],
] as const)('limits %s to the selected deadline', async (role, deadline) => {
  const selected = cli('a'.repeat(64))
  const sender = await createCursorConnection(async () => selected).bindJourney(undefined, role)
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  try {
    await sender.run('proposal')
    expect(timeout).toHaveBeenCalledWith(deadline)
  } finally {
    timeout.mockRestore()
  }
})

it('owns a single dispatch tied to the selected bundle and account', async () => {
  const selected = cli('a'.repeat(64))
  const connection = createCursorConnection(async () => selected)
  const sender = await connection.bindJourney()
  expect(sender.identity).toEqual({
    bundleSha256: selected.bundleSha256,
    accountFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    protocol: 'cursor-acp/v1',
  })
  await expect(sender.run('proposal', undefined, { managedWorkerModel: 'auto' })).resolves.toBe('{"status":"ok"}')
  await expect(sender.run('proposal')).rejects.toThrow('Connect Grok Build')
  expect(selected.lookup).toHaveBeenCalledOnce()
  expect(selected.lookup).toHaveBeenCalledWith(expect.any(Function), expect.any(AbortSignal), { journey: true })
})

it.each([cli('b'.repeat(64)), cli('a'.repeat(64), 456)])(
  'refuses to dispatch when the bundle or account changes',
  async replacement => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(cli('a'.repeat(64)))
      .mockResolvedValue(replacement)
    const sender = await createCursorConnection(resolve).bindJourney()
    await expect(sender.run('proposal')).rejects.toThrow('Connect Grok Build')
    expect(replacement.lookup).not.toHaveBeenCalled()
  },
)

it.each(['unauthenticated', 'partially-authenticated'])(
  'refuses Journey binding for %s status even when legacy auth flags are true',
  async status => {
    const selected = cli('a'.repeat(64), 123, status)
    await expect(createCursorConnection(async () => selected).bindJourney()).rejects.toThrow('Connect Grok Build')
    expect(selected.lookup).not.toHaveBeenCalled()
  },
)

it('reuses the bound account and cached model catalog', async () => {
  const selected = cli('a'.repeat(64))
  runModels.mockResolvedValue([{ value: 'auto', label: 'Auto' }])
  const connection = createCursorConnection(async () => selected)
  const sender = await connection.bindJourney()
  const first = await sender.modelOptions()
  const second = await sender.modelOptions()
  expect(first).toBe(second)
  expect(selected.auth).toHaveBeenCalledTimes(1)
  expect(selected.lookup).toHaveBeenCalledOnce()
  await connection.signOut()
  await expect(sender.modelOptions()).rejects.toThrow('Connect Grok Build')
})

it('deduplicates simultaneous catalog reads through bound and public entry points', async () => {
  const selected = cli('a'.repeat(64))
  const gate = Promise.withResolvers<Array<{ value: string; label: string }>>()
  selected.lookup.mockImplementation(async () => gate.promise as never)
  const connection = createCursorConnection(async () => selected)
  const sender = await connection.bindJourney()
  const first = sender.modelOptions()
  const second = connection.modelOptions()
  await vi.waitFor(() => expect(selected.lookup).toHaveBeenCalledOnce())
  gate.resolve([{ value: 'auto', label: 'Auto' }])
  expect(await first).toEqual([{ value: 'auto', label: 'Auto' }])
  expect(await second).toEqual([{ value: 'auto', label: 'Auto' }])
})

it('returns immediately during cold preparation and starts just one login after verification', async () => {
  const ready = Promise.withResolvers<CursorCli>()
  const login = Promise.withResolvers<{ exitCode: number; output: string }>()
  const auth = vi.fn<CursorCli['auth']>().mockReturnValue(login.promise)
  const resolve = vi.fn(() => ready.promise)
  const connection = createCursorConnection(resolve, async () => true)
  const preparing = { state: 'authorizing', preparing: true, attemptId: expect.any(String) }
  expect(await connection.signIn()).toEqual(preparing)
  expect(await connection.signIn()).toEqual(preparing)
  expect(resolve).toHaveBeenCalledOnce()
  expect(auth).not.toHaveBeenCalled()
  ready.resolve({ ...cli('a'.repeat(64)), auth })
  await vi.waitFor(() => expect(auth).toHaveBeenCalledOnce())
  expect(await connection.status()).toEqual(preparing)
  auth.mock.calls[0][2]?.()
  expect(await connection.status()).toEqual({ state: 'authorizing', attemptId: expect.any(String) })
  login.resolve({ exitCode: 1, output: '' })
  await vi.waitFor(async () => expect((await connection.status()).state).toBe('failed'))
})

it('does not launch Grok when preparation completes after cancellation', async () => {
  const ready = Promise.withResolvers<CursorCli>()
  const selected = cli('a'.repeat(64))
  const connection = createCursorConnection(
    () => ready.promise,
    async () => true,
  )
  const first = await connection.signIn()
  expect(first.attemptId).toBeTruthy()
  expect((await connection.cancel(first.attemptId!)).state).toBe('disconnected')
  ready.resolve(selected)
  await new Promise(resolve => setImmediate(resolve))
  expect(selected.auth).not.toHaveBeenCalled()
  expect(await connection.status()).toEqual({ state: 'disconnected' })
})

it('aborts Grok without logging out and protects a later attempt', async () => {
  const login = Promise.withResolvers<{ exitCode: number; output: string }>()
  const auth = vi.fn<CursorCli['auth']>().mockReturnValue(login.promise)
  const connection = createCursorConnection(async () => ({ ...cli('a'.repeat(64)), auth }))
  const first = await connection.signIn()
  expect((await connection.cancel(first.attemptId!)).state).toBe('disconnected')
  expect(auth.mock.calls[0][1]?.aborted).toBe(true)
  const retry = await connection.signIn()
  expect(await connection.cancel(first.attemptId!)).toEqual(retry)
  expect(auth.mock.calls[1][1]?.aborted).toBe(false)
  await connection.cancel(retry.attemptId!)
  login.reject(new Error('cancelled'))
  expect(auth.mock.calls.map(([cmd]) => cmd)).toEqual(['login', 'login'])
})
