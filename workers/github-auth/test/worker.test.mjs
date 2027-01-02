import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import worker from '../worker.mjs'
const host = 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev'
const origin = 'http://127.0.0.1:3000'
const env = {
  GITHUB_CLIENT_ID: 'test',
  GITHUB_CLIENT_SECRET: 'fixture',
  GITHUB_APP_SLUG: 'appraisejs-automation',
  HANDOFF_KEY: randomBytes(32).toString('base64url'),
}
const verifier = randomBytes(32).toString('base64url')
const state = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
const start = '/github/start?' + new URLSearchParams({ origin, state, challenge })
const get = (path, cookie = '') => worker.fetch(new Request(host + path, { headers: { cookie } }), env)
const post = (path, data, headers = {}) =>
  worker.fetch(
    new Request(host + '/github/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(data),
    }),
    env,
  )
const cookie = r => r.headers.get('set-cookie').split(';')[0]
const next = r => new URL(r.headers.get('location'))
test('installation, user OAuth, ticket exchange and refresh', async t => {
  const first = await get(start)
  assert.equal(next(first).pathname, '/apps/appraisejs-automation/installations/new')
  assert.match(first.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Lax/)
  const setup = '/github/setup?installation_id=42&state=' + next(first).searchParams.get('state')
  assert.equal((await get(setup)).status, 400)
  const second = await get(setup, cookie(first))
  assert.equal(next(second).searchParams.get('code_challenge'), challenge)
  const callback = '/github/callback?code=one-time-code&state=' + next(second).searchParams.get('state')
  assert.equal((await get(callback, cookie(first))).status, 400)
  const back = next(await get(callback, cookie(second)))
  assert.equal(back.origin, origin)
  assert.equal(back.pathname, '/api/automation-repository/github')
  assert.equal(back.searchParams.get('state'), state)
  assert.ok(!back.href.includes('one-time-code'))
  const ticket = back.searchParams.get('ticket')
  const data = { ticket, state, verifier }
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      access_token: 'short',
      refresh_token: 'long-secret',
      expires_in: 3600,
      refresh_token_expires_in: 86400,
    }),
  )
  for (const invalid of [
    { ...data, verifier: state },
    { ...data, state: verifier },
    { ...data, ticket: ticket + 'abc' },
  ])
    assert.equal((await post('exchange', invalid)).status, 400)
  assert.equal((await post('refresh', { refresh: ticket })).status, 400)
  assert.equal((await post('exchange', data, { origin })).status, 400)
  assert.equal(upstream.mock.calls.length, 0)
  const result = await (await post('exchange', data)).json()
  assert.equal(result.installation, '42')
  assert.equal(result.access_token, 'short')
  assert.ok(!result.refresh_token.includes('long-secret'))
  assert.equal(upstream.mock.calls[0].arguments[1].body.get('code_verifier'), verifier)
  assert.equal((await post('refresh', { refresh: result.refresh_token })).status, 200)
  assert.equal(upstream.mock.calls[1].arguments[1].body.get('refresh_token'), 'long-secret')
  upstream.mock.mockImplementation(async () => Response.redirect('https://example.org', 307))
  assert.equal((await post('refresh', { refresh: result.refresh_token })).status, 503)
  assert.equal(upstream.mock.calls[2].arguments[1].redirect, 'manual')
  assert.equal(upstream.mock.calls.length, 3)
})
test('rejects foreign return addresses and ambiguous state', async () => {
  for (const value of [
    'https://example.org',
    'http://localhost.example.org',
    'http://127.0.0.1:3000/other',
    'http://localhost@evil.example',
  ]) {
    assert.equal((await get(start.replace(encodeURIComponent(origin), encodeURIComponent(value)))).status, 400)
  }
  assert.equal((await get(start + '&state=' + state)).status, 400)
})
test('existing installations can sign in and cancel safely', async () => {
  const first = await get(start + '&mode=signin')
  assert.equal(next(first).pathname, '/login/oauth/authorize')
  const cancel = '/github/callback?error=access_denied&state='
  assert.equal((await get(cancel + state, cookie(first))).status, 400)
  assert.equal(
    next(await get(cancel + next(first).searchParams.get('state'), cookie(first))).searchParams.get('error'),
    'cancelled',
  )
})
