import { expect, it } from 'vitest'
import { asChatGptRequestError, chatGptEventError, chatGptResponseError } from './chatgpt-request-error'

const refusal = (status: number, body: unknown) => chatGptResponseError(Response.json(body, { status }))

it.each([
  [401, { code: 'subscription_sharing_invalid_user' }, 'saved sign-in'],
  [403, { code: 'subscription_sharing_user_not_eligible' }, 'isn’t allowed for this account'],
  [429, { code: 'subscription_sharing_usage_limit_exceeded' }, 'usage limit'],
  [429, { code: 'rate_limit_exceeded' }, 'limiting requests'],
  [400, { code: 'context_length_exceeded' }, 'too long'],
  [404, { code: 'model_not_found' }, 'selected model'],
  [400, { code: 'unsupported_parameter', param: 'text.format.schema' }, ': text.format.schema.'],
  [400, { message: "Unsupported parameter: 'stream_id'" }, ': stream_id.'],
  [400, { code: 'some_new_code' }, 'code some_new_code.'],
])('explains an HTTP %s refusal from %j', async (status, error, expected) => {
  await expect(refusal(status, { error })).resolves.toMatchObject({
    refused: true,
    message: expect.stringContaining(expected),
  })
})

it('uses the HTTP status when OpenAI sends no readable error', async () => {
  await expect(refusal(401, { detail: 'not accepted' })).resolves.toMatchObject({
    message: expect.stringContaining('saved sign-in'),
  })
  await expect(chatGptResponseError(new Response('<html>', { status: 503 }))).resolves.toMatchObject({
    refused: false,
    message: expect.stringContaining('temporarily unavailable'),
  })
})

it('explains responses that fail or stop part way through a stream', () => {
  const failed = { type: 'response.failed', response: { error: { code: 'server_error', message: 'x' } } }
  expect(chatGptEventError(failed).message).toContain('temporarily unavailable')
  const filtered = { type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } }
  expect(chatGptEventError(filtered).message).toContain('content policy')
  const documented = { type: 'error', code: 'rate_limit_exceeded', message: 'x', param: null }
  expect(chatGptEventError(documented).message).toContain('limiting requests')
})

it('never repeats provider text, even from the fields that normally hold identifiers', async () => {
  const secrets = ['sk-proj-Ab12', 'tester@example.com', 'org-9XyZ', 'eyJhbGciOi.payload.sig']
  for (const secret of secrets) {
    const { message } = await refusal(400, {
      error: { code: secret, type: secret, param: secret, message: `Unsupported parameter: ${secret} for ${secret}` },
    })
    for (const value of secrets) expect(message).not.toContain(value)
    expect(message).toContain('without a reason that Appraise can show')
  }
})

it('names timeouts and network failures and leaves other errors private', () => {
  expect(asChatGptRequestError(new DOMException('x', 'TimeoutError'))?.message).toContain('time limit')
  expect(asChatGptRequestError(new TypeError('fetch failed'))?.message).toContain('couldn’t reach ChatGPT')
  expect(asChatGptRequestError(new Error('private path'))).toBeUndefined()
})

it.each([
  ['a refusal', () => refusal(429, { error: { code: 'rate_limit_exceeded' } }), true],
  ['a failure that OpenAI reported', () => refusal(503, { error: { code: 'server_is_overloaded' } }), true],
  ['a gateway failure', () => chatGptResponseError(new Response('<html>', { status: 502 })), false],
  ['a response that failed', () => chatGptEventError({ type: 'response.failed', response: {} }), true],
  ['no connection', () => asChatGptRequestError(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })), true],
  [
    'a lost connection',
    () => asChatGptRequestError(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })),
    false,
  ],
  ['a timeout', () => asChatGptRequestError(new DOMException('x', 'TimeoutError')), false],
])('knows whether %s means the request is over', async (_, failure, ended) => {
  expect(await failure()).toMatchObject({ ended })
})

it.each([408, 500, 502, 503, 504])('retains uncertain cleanup for HTTP %i with a gateway error body', async status => {
  for (const error of [{}, { code: 'gateway_timeout' }, { message: 'Upstream unavailable' }])
    await expect(refusal(status, { error })).resolves.toMatchObject({ refused: false, ended: false })
})
