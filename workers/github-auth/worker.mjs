import { EncryptJWT, jwtDecrypt, base64url } from 'jose'

const host = 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev'
const callback = host + '/github/callback'
const cookie = '__Host-appraise-github'
const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
}
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
const proof = /^[\w-]{43}$/
function check(value) {
  if (!value) throw new Error('Invalid request')
}
function reply(body, status = 200) {
  return Response.json(body, { status, headers })
}
function redirect(url, session = '') {
  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      location: url,
      'set-cookie': cookie + '=' + session + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + (session ? 900 : 0),
    },
  })
}
function single(params, name, pattern) {
  const value = params.get(name)
  check(params.getAll(name).length === 1 && pattern.test(value ?? ''))
  return value
}
function loopback(origin) {
  check(
    /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[1-9]\d{0,4})?$/.test(origin) &&
      new URL(origin).origin === origin,
  )
  return origin + '/api/automation-repository/github'
}
function seal(env, kind, data, seconds) {
  return new EncryptJWT(data)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(host)
    .setAudience(kind + ':' + env.GITHUB_CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
    .encrypt(base64url.decode(env.HANDOFF_KEY))
}
async function open(env, kind, value) {
  check(typeof value === 'string' && value.length < 4096)
  const { payload } = await jwtDecrypt(value, base64url.decode(env.HANDOFF_KEY), {
    issuer: host,
    audience: kind + ':' + env.GITHUB_CLIENT_ID,
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
    requiredClaims: ['exp', 'iat'],
  })
  return payload
}
function getSession(request) {
  const pairs = (request.headers.get('cookie') ?? '').split(/;\s*/).filter(pair => pair.startsWith(cookie + '='))
  check(pairs.length === 1)
  return pairs[0].slice(cookie.length + 1)
}
async function oauth(env, session) {
  const nonce = random()
  const query = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: callback,
    state: nonce,
    code_challenge_method: 'S256',
    code_challenge: session.challenge,
  })
  return redirect(
    'https://github.com/login/oauth/authorize?' + query,
    await seal(env, 'oauth', { ...session, nonce }, 900),
  )
}
async function browser(request, env, url) {
  const params = url.searchParams
  if (url.pathname === '/github/start') {
    const origin = params.get('origin')
    loopback(origin)
    const session = {
      origin,
      state: single(params, 'state', proof),
      challenge: single(params, 'challenge', proof),
      nonce: random(),
    }
    if (params.get('mode') === 'signin') return oauth(env, session)
    return redirect(
      'https://github.com/apps/' + env.GITHUB_APP_SLUG + '/installations/new?state=' + session.nonce,
      await seal(env, 'install', session, 900),
    )
  }
  const setup = url.pathname === '/github/setup'
  check(setup || url.pathname === '/github/callback')
  const session = await open(env, setup ? 'install' : 'oauth', getSession(request))
  check(single(params, 'state', proof) === session.nonce)
  const destination = loopback(session.origin) + '?state=' + session.state
  if (params.has('error')) return redirect(destination + '&error=cancelled')
  if (setup) {
    if (!params.has('installation_id') || params.get('setup_action') === 'request')
      return redirect(destination + '&error=pending')
    const installation = single(params, 'installation_id', /^[1-9]\d{0,19}$/)
    return oauth(env, { ...session, installation })
  }
  const code = single(params, 'code', /^[\w-]{6,512}$/)
  // The browser receives neither tokens nor a usable code. The local process retains the PKCE verifier.
  const ticket = await seal(
    env,
    'exchange',
    { code, challenge: session.challenge, state: session.state, installation: session.installation },
    90,
  )
  return redirect(destination + '&ticket=' + ticket)
}
async function readBody(request) {
  check(!request.headers.has('origin') && request.headers.get('content-type') === 'application/json' && request.body)
  const reader = request.body.getReader()
  let text = ''
  const decoder = new TextDecoder()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (text.length + value.byteLength > 6144) {
      await reader.cancel()
      throw new Error('Too large')
    }
    text += decoder.decode(value)
  }
  return JSON.parse(text)
}
async function redeem(request, env, path) {
  const exchange = path === '/github/exchange'
  check(exchange || path === '/github/refresh')
  const body = await readBody(request)
  let grant, installation
  if (exchange) {
    const ticket = await open(env, 'exchange', body.ticket)
    check(typeof body.verifier === 'string' && proof.test(body.verifier) && body.state === ticket.state)
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.verifier))
    check(base64url.encode(new Uint8Array(hash)) === ticket.challenge)
    installation = ticket.installation
    grant = { code: ticket.code, code_verifier: body.verifier, redirect_uri: callback }
  } else {
    const refresh = await open(env, 'refresh', body.refresh)
    grant = { grant_type: 'refresh_token', refresh_token: refresh.token }
  }
  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'AppraiseJS-GitHub-Auth',
    },
    body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, ...grant }),
    signal: AbortSignal.timeout(12000),
  })
  if ((response.status >= 300 && response.status < 400) || response.status >= 500 || response.status === 429)
    return reply({ error: 'unavailable' }, 503)
  const result = await response.json()
  if (!response.ok || !result.access_token || result.error) return reply({ error: 'reconnect' }, 401)
  const { access_token, expires_in, refresh_token, refresh_token_expires_in } = result
  check(
    typeof access_token === 'string' &&
      Number.isSafeInteger(expires_in) &&
      expires_in > 0 &&
      typeof refresh_token === 'string' &&
      refresh_token.length > 0 &&
      Number.isSafeInteger(refresh_token_expires_in) &&
      refresh_token_expires_in > 0,
  )
  return reply({
    installation,
    access_token,
    expires_in,
    refresh_token: await seal(env, 'refresh', { token: refresh_token }, refresh_token_expires_in),
    refresh_token_expires_in,
  })
}
const worker = {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.origin !== host) return reply({ error: 'unknown_host' }, 404)
    if (
      !env.GITHUB_CLIENT_ID ||
      !env.GITHUB_CLIENT_SECRET ||
      !proof.test(env.HANDOFF_KEY ?? '') ||
      !/^[a-z0-9-]+$/.test(env.GITHUB_APP_SLUG ?? '')
    )
      return reply({ error: 'not_configured' }, 503)
    try {
      if (request.method === 'GET') {
        if (url.pathname === '/health') return reply({ service: 'appraisejs-github-auth', version: 1 })
        return await browser(request, env, url)
      }
      if (request.method === 'POST' && !url.search) return await redeem(request, env, url.pathname)
      return reply({ error: 'unsupported' }, 405)
    } catch {
      if (request.method === 'GET')
        return new Response(
          'This GitHub connection has expired or was started outside AppraiseJS. Return to Integrations → Repository in AppraiseJS and select GitHub.',
          { status: 400, headers },
        )
      return reply({ error: 'invalid_grant' }, 400)
    }
  },
}
export default worker
