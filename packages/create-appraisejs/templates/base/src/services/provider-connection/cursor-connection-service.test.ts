import { expect, it, vi } from 'vitest'

const { runJourney } = vi.hoisted(() => ({ runJourney: vi.fn() }))
vi.mock('./cursor-acp', () => ({ requestCursorJourney: runJourney }))

import type { CursorCli } from './cursor-cli'
import { createCursorConnection } from './cursor-connection-service'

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
