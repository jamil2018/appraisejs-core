import { afterEach, expect, it, vi } from 'vitest'
import { grokFixture } from '@/test/grok-sdk-fixture'
import { createCursorReadProvider } from './cursor-read-provider'

afterEach(() => vi.unstubAllEnvs())
it('only performs a reviewed local read for the exact action and keeps the query out of SDK requests', async () => {
  vi.stubEnv('CURSOR_API_KEY', 'synthetic-user')
  const { connection, output, send } = grokFixture()
  await connection.signIn('api-key')
  const lookup = vi.fn(async () => [])
  const input = {
    query: { kind: 'TEST_CASE' as const, query: 'Guest checkout' },
    lookup,
    signal: AbortSignal.timeout(5000),
  }
  output.chunks = ['{"action":"workspace_record_search","extra":true}']
  const invalid = await createCursorReadProvider(connection.bindLookup)
  expect(await invalid(input)).toBe('failed')
  output.chunks = ['{"action":"workspace_record_search"}']
  const valid = await createCursorReadProvider(connection.bindLookup)
  expect(await valid(input)).toBe('completed')
  expect(lookup).toHaveBeenCalledOnce()
  expect(JSON.stringify(send.mock.calls)).not.toContain('Guest checkout')
})
