import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

export function nativeSessionFixture() {
  const values = [
    { ref: 'ROLE_A', username: 'user-a-' + randomUUID(), password: 'password-a-' + randomUUID() },
    { ref: 'ROLE_B', username: 'user-b-' + randomUUID(), password: 'password-b-' + randomUUID() },
  ]
  const cookies = new Map<string, string>()
  const hits = { loginPosts: 0, roleA: 0, roleB: 0, anonymous: 0, rejected: 0 }
  let override = false,
    changed = false,
    held = false
  let holdResolve: () => void = () => {}
  let holdSeen = new Promise<void>(resolve => {
    holdResolve = resolve
  })
  const server = createServer((request, response) => {
    request.on('error', () => response.destroy())
    response.on('error', () => {})
    const role = cookies.get(
      String(request.headers.cookie ?? '')
        .split(';')
        .map(x => x.trim())
        .find(x => x.startsWith('fixtureAuth='))
        ?.slice('fixtureAuth='.length) ?? '',
    )
    const url = new URL(request.url ?? '/', 'http://fixture.invalid')
    if (url.pathname === '/login' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
      response.end(
        '<!doctype html><title>Fixture login</title><form method="POST" action="/signin"><input id="username" name="username" autocomplete="username" type="text"><input id="password" name="password" type="password"><button id="submit" type="submit"' +
          (override ? ' formaction="/unreviewed"' : '') +
          '>Sign in</button></form>',
      )
      return
    }
    if (url.pathname === '/signin' && request.method === 'POST') {
      hits.loginPosts++
      let encoded = ''
      request.on('data', piece => {
        encoded += piece
        if (encoded.length > 32768) request.destroy()
      })
      request.on('end', () => {
        const body = new URLSearchParams(encoded)
        const index = values.findIndex(v => v.username === body.get('username') && v.password === body.get('password'))
        if (index < 0 || [...body.keys()].length !== 2) {
          hits.rejected++
          response.writeHead(401).end()
          return
        }
        const token = randomUUID()
        cookies.set(token, index === 0 ? 'Role A' : 'Role B')
        response
          .writeHead(303, {
            Location: '/account',
            'Set-Cookie': 'fixtureAuth=' + token + '; Path=/; HttpOnly; SameSite=Lax',
            'Cache-Control': 'no-store',
          })
          .end()
      })
      return
    }
    if (url.pathname === '/account' && request.method === 'GET') {
      if (role === 'Role A') hits.roleA++
      else if (role === 'Role B') hits.roleB++
      else hits.anonymous++
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
      response.end(
        '<!doctype html><title>Account</title><h1 id="role">' +
          (role ? (changed && role === 'Role A' ? 'Changed role' : role) : 'Anonymous') +
          '</h1>',
      )
      return
    }
    if (url.pathname === '/hold' && request.method === 'GET' && held) {
      holdResolve()
      return
    }
    if (url.pathname === '/' && request.method === 'GET') {
      response
        .writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
        .end('<!doctype html><title>Fixture home</title><a href="/login">Login</a>')
      return
    }
    if (url.pathname === '/favicon.ico') {
      response.writeHead(404).end()
      return
    }
    hits.rejected++
    response.writeHead(404).end()
  })
  return {
    server,
    values,
    hits,
    reset() {
      for (const key of Object.keys(hits) as (keyof typeof hits)[]) hits[key] = 0
      cookies.clear()
    },
    change(failure: boolean) {
      changed = failure
    },
    overrideForm(value: boolean) {
      override = value
    },
    hold() {
      held = true
      holdSeen = new Promise<void>(resolve => {
        holdResolve = resolve
      })
      return holdSeen
    },
  }
}
