import { afterEach, expect, it, vi } from 'vitest'
import { chatReadiness } from '@/services/conversation/chat-readiness'
import { POST } from './route'

vi.mock('@/services/conversation/chat-readiness', () => ({ chatReadiness: { presence: vi.fn() } }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it('only accepts bounded, same-origin local tab signals with Chat control enabled', async () => {
  const url = 'http://127.0.0.1:48693'
  const tab = crypto.randomUUID()
  const post = (origin = url, id: string = tab, event = 'open') =>
    POST(
      new Request(url + '/api/conversations/presence', {
        method: 'POST',
        headers: { origin, 'x-appraise-tab': id, 'x-appraise-presence': event },
      }),
    )
  expect((await post('')).status).toBe(403)
  expect((await post('https://example.org')).status).toBe(403)
  expect((await post(url, 'bad')).status).toBe(400)
  expect((await post(url, tab, 'bad')).status).toBe(400)
  expect(chatReadiness.presence).not.toHaveBeenCalled()
  expect((await post()).status).toBe(204)
  expect(chatReadiness.presence).toHaveBeenCalledWith(tab, 'open')
})
