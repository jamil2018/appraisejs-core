import { afterEach, expect, it, vi } from 'vitest'
import { chatReplySelectionSchema } from '@/lib/conversation/reply-selection'
import { readChatGptJourneyModelOptions, bindChatGptJourneySender } from './chatgpt-journey-sender'

vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => true,
  chatGptConnection: {
    readLookupProfile: async () => ({ key: 'fixture' }),
    readLookupAccessToken: async () => 'fixture-token',
  },
}))
afterEach(() => {
  vi.unstubAllGlobals()
})

it.each([
  {
    models: [
      { slug: 'gpt-7-sol', visibility: 'list' },
      { slug: 'gpt-7-hidden', visibility: 'hidden' },
      { slug: 'gpt-7-audio', visibility: 'list' },
    ],
  },
  { data: [{ id: 'gpt-7-sol' }, { id: 'gpt-7-sol' }, { id: 'gpt-7-realtime-preview' }, { id: 'other' }] },
])('offers newly listed text models and rechecks the exact choice before dispatch', async catalog => {
  const transport = vi.fn().mockImplementation(async () => Response.json(catalog))
  vi.stubGlobal('fetch', transport)
  expect(await readChatGptJourneyModelOptions()).toEqual([{ value: 'gpt-7-sol', label: 'GPT-7 Sol' }])
  expect(chatReplySelectionSchema.safeParse({ provider: 'CHATGPT', model: 'gpt-7-sol' }).success).toBe(true)
  expect(chatReplySelectionSchema.safeParse({ provider: 'CHATGPT', model: 'gpt-7-audio' }).success).toBe(false)
  await expect(bindChatGptJourneySender('fixture', 'gpt-7-hidden')).rejects.toThrow('unavailable')
  expect(transport).toHaveBeenCalledTimes(2)
})
