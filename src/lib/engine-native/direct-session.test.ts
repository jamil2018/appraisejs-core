import { describe, expect, it } from 'vitest'
import { directSessionSource } from './direct-session'
const sessionModule = { exports: {} as { createDirectSession: (input: { origin: string }) => Session } }
type Session = {
  prepareRequest: (
    url: string,
    value?: { headers?: Record<string, string>; body?: string | Buffer },
  ) => string | undefined
  prepareResponse: (value: { url: string; statusCode: number; rawHeaders: string[]; body: string | Buffer }) => {
    rawHeaders: string[]
    commit: () => void
  }
  assertNoExposedCookie: (value: string | Buffer) => void
  receipt: () => Record<string, string | number>
  close: () => void
}
new Function('module', directSessionSource)(sessionModule)
const origin = 'https://127.0.0.1:44317'
const path = origin + '/cart'
const secret = 'SYNTHETIC_TOKEN_574e30fdc6a7'
const header = 'visitor=' + secret + '; Secure; HttpOnly; Path=/; SameSite=Strict'
const response = (rawHeaders: string[] = ['Set-Cookie', header, 'Content-Type', 'text/plain'], body = 'safe') => ({
  url: path,
  statusCode: 200,
  rawHeaders,
  body,
})
const fresh = () => sessionModule.exports.createDirectSession({ origin })
function establish(session: Session) {
  expect(session.prepareRequest(path)).toBeUndefined()
  const staged = session.prepareResponse(response())
  expect(staged.rawHeaders).toEqual(['Content-Type', 'text/plain'])
  staged.commit()
}
describe('shared emitted direct-session worker custody', () => {
  it('allows one opaque exact-origin host-only token, strips response and forwards only in custody', () => {
    const s = fresh()
    establish(s)
    expect(s.prepareRequest(origin + '/next', { headers: { accept: 'application/json' } })).toBe('visitor=' + secret)
    s.prepareResponse({ ...response([], 'safe'), url: origin + '/next' }).commit()
    expect(s.receipt()).toEqual({
      directSessionPolicy: 'ephemeral-exact-origin-cookie-v1',
      directSessionAcceptedCookies: 1,
      directSessionCookieRequests: 1,
      directSessionStrippedCookieResponses: 1,
      directSessionRejectedCookies: 0,
    })
    expect(JSON.stringify(s.receipt())).not.toContain(secret)
    s.close()
    expect(() => s.prepareRequest(path)).toThrow('Managed direct session custody denied.')
    const other = fresh()
    expect(other.prepareRequest(path)).toBeUndefined()
    other.close()
  })
  it.each([
    header + '; Domain=127.0.0.1',
    header + '; Max-Age=3600',
    header + '; Expires=Wed, 01 Jan 2028 00:00:00 GMT',
    header.replace('; Secure', ''),
    header.replace('; HttpOnly', ''),
    header.replace('Path=/', 'Path=/cart'),
    header.replace('SameSite=Strict', 'SameSite=None'),
    header + '; Partitioned',
    header + '; Secure',
    header.replace(secret, 'short'),
    header + '\r\nInjected: value',
  ])('refuses unsupported or ambiguous cookie attributes without echoing token', value => {
    const s = fresh()
    s.prepareRequest(path)
    expect(() => s.prepareResponse(response(['Set-Cookie', value]))).toThrow('Managed direct session custody denied.')
    expect(s.receipt().directSessionRejectedCookies).toBe(1)
    expect(() => s.prepareRequest(path)).toThrow()
  })
  it('rejects duplicates, Set-Cookie2, rotation and token body/headers/reflection before browser fulfillment', () => {
    for (const raw of [
      ['Set-Cookie', header, 'Set-Cookie', header],
      ['Set-Cookie2', header],
      ['Set-Cookie', header, 'X-Reflected', secret],
    ]) {
      const s = fresh()
      s.prepareRequest(path)
      expect(() => s.prepareResponse(response(raw))).toThrow()
    }
    for (const body of [secret, [...secret].map(c => '%' + c.charCodeAt(0).toString(16)).join('')]) {
      const s = fresh()
      s.prepareRequest(path)
      expect(() => s.prepareResponse(response(undefined, body))).toThrow()
    }
    const s = fresh()
    establish(s)
    s.prepareRequest(path)
    expect(() => s.prepareResponse(response())).toThrow()
    const reflected = fresh()
    reflected.prepareRequest(path, { body: secret })
    expect(() => reflected.prepareResponse(response())).toThrow()
  })
  it('refuses foreign origin, ambient Cookie/auth, token in broker path, concurrently outstanding requests and late commits', () => {
    const s = fresh()
    establish(s)
    expect(() => s.assertNoExposedCookie('/broker?session=' + secret)).toThrow()
    for (const v of [
      { url: 'https://example.com/cart', headers: {} },
      { url: path, headers: { Cookie: 'ambient=unsafe' } },
      { url: path, headers: { Authorization: 'Bearer unsafe' } },
    ]) {
      const other = fresh()
      expect(() => other.prepareRequest(v.url, { headers: v.headers })).toThrow()
    }
    const concurrent = fresh()
    concurrent.prepareRequest(path)
    expect(() => concurrent.prepareRequest(path)).toThrow()
    const late = fresh()
    late.prepareRequest(path)
    const staged = late.prepareResponse(response())
    late.close()
    expect(() => staged.commit()).toThrow()
    const redirected = fresh()
    redirected.prepareRequest(path)
    expect(() => redirected.prepareResponse({ ...response(), statusCode: 302 })).toThrow()
  })
})
