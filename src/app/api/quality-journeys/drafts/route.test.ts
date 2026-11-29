import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ create: vi.fn(), save: vi.fn() }))
vi.mock('@/app/(base)/quality-journeys/quality-journey-actions', () => ({
  createQualityJourneyDraftAction: mocks.create,
  saveQualityJourneyDraftAction: mocks.save,
}))

import { POST } from './route'

const origin = 'http://127.0.0.1:3210'
const url = `${origin}/api/quality-journeys/drafts?project=original-project`
const input = { requirement: { objective: 'Check checkout' } }

function request({ kind = 'create', target = url, source = origin, contentType = 'application/json' } = {}) {
  return new Request(target, {
    method: 'POST',
    headers: {
      origin: source,
      host: new URL(origin).host,
      'content-type': contentType,
      cookie: 'appraise-active-project=destination-project',
    },
    body: JSON.stringify({ kind, input }),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.create.mockResolvedValue({ status: 201, success: true })
  mocks.save.mockResolvedValue({ status: 409, success: false, error: 'A newer saved version exists.' })
})

it('pins creation to the original project even after the cookie changes', async () => {
  expect((await POST(request())).status).toBe(201)
  expect(mocks.create).toHaveBeenCalledWith(input, 'original-project')
  expect(mocks.save).not.toHaveBeenCalled()
})

it('accepts the real loopback host when Next normalizes its internal URL', async () => {
  expect((await POST(request({ target: url.replace('127.0.0.1', 'localhost') }))).status).toBe(201)
  expect(mocks.create).toHaveBeenCalledWith(input, 'original-project')
})

it('returns original draft version conflicts to the caller', async () => {
  const response = await POST(request({ kind: 'save' }))
  expect(response.status).toBe(409)
  await expect(response.json()).resolves.toMatchObject({ success: false, error: 'A newer saved version exists.' })
  expect(mocks.save).toHaveBeenCalledWith(input, 'original-project', true)
})

it('requires a same-origin JSON request and explicit original project', async () => {
  expect((await POST(request({ source: 'https://example.com' }))).status).toBe(403)
  expect((await POST(request({ contentType: 'text/plain' }))).status).toBe(415)
  expect((await POST(request({ target: url.split('?')[0] }))).status).toBe(400)
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.save).not.toHaveBeenCalled()
})
