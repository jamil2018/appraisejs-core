import { request as http, type Page, type Route } from 'playwright'
/** Authorize one exact main-document GET at a time. Browser redirect handling is never given the next hop.
 * Keep this guard installed until the caller closes the dedicated browser, including on checkpoint errors.
 */
export async function guardVerifiedPage(page: Page, scope: { origin: string; routes: string[]; allowSearch: boolean }) {
  const context = page.context()
  if (page.url() !== 'about:blank' || context.pages().length !== 1) throw new Error('OBSERVER_REQUIRES_FRESH_CONTEXT')
  let expected: string | null = null
  let loaded: string | null = null
  let blocked: string | null = null
  let pending: Promise<void> | undefined
  let uncertain = false
  const deny = (code: string) => {
    blocked ??= code
  }
  context.on('page', other => {
    if (other !== page) {
      deny('UNEXPECTED_WINDOW')
      void other.close().catch(() => undefined)
    }
  })
  await context.routeWebSocket('**/*', async socket => {
    deny('UNAPPROVED_CONNECTION')
    await socket.close()
  })
  async function handle(route: Route) {
    const request = route.request()
    if (
      !expected ||
      request.url() !== expected ||
      request.method() !== 'GET' ||
      request.resourceType() !== 'document' ||
      request.frame() !== page.mainFrame() ||
      request.redirectedFrom()
    ) {
      deny('UNAPPROVED_REQUEST')
      await route.abort()
      return
    }
    expected = null
    // Reserve synchronously, before even opening the private HTTP client. A second denied request
    // cannot finish or overwrite this particular dispatch.
    pending = dispatch(route)
    await pending
  }
  async function dispatch(route: Route) {
    const request = route.request()
    // Never release credentials, cookies, Referer, redirects or auth challenges, even to the target.
    // An isolated, one-request cookie jar also prevents a target's Set-Cookie response or page script
    // from granting access to a subsequent design observation.
    const client = await http.newContext({ extraHTTPHeaders: { 'accept-language': 'en-US' } })
    try {
      uncertain = true
      const response = await client.get(request.url(), {
        headers: { accept: 'text/html' },
        timeout: 5000,
        maxRedirects: 0,
        maxRetries: 0,
      })
      uncertain = false
      const headers = response.headers()
      if (
        response.status() !== 200 ||
        response.url() !== request.url() ||
        !/^text\/html(?:\s*;|$)/i.test(headers['content-type'] ?? '') ||
        headers.refresh ||
        headers['content-disposition']
      ) {
        deny(response.status() >= 300 && response.status() < 400 ? 'REDIRECT_BLOCKED' : 'DOCUMENT_UNAVAILABLE')
        await route.abort()
        return
      }
      // Do not relax an existing policy. Only inline styles/scripts and same-origin form targets are usable.
      const policy =
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-src 'none'; worker-src 'none'; connect-src 'none'"
      const body = await response.body()
      if (body.length > 2_000_000) {
        deny('DOCUMENT_LIMIT')
        await route.abort()
        return
      }
      loaded = request.url()
      await route.fulfill({
        status: 200,
        body,
        headers: {
          'content-type': headers['content-type'],
          'cache-control': 'no-store',
          'content-security-policy': [headers['content-security-policy'], policy].filter(Boolean).join(', '),
          'referrer-policy': 'no-referrer',
          'x-dns-prefetch-control': 'off',
        },
      })
    } finally {
      await client.dispose()
    }
  }
  await context.route('**/*', async route => {
    try {
      await handle(route)
    } catch {
      deny(uncertain ? 'REQUEST_UNCERTAIN' : 'REQUEST_FAILED')
      await route.abort().catch(() => undefined)
    }
  })
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame() || frame.url() !== loaded) deny('UNEXPECTED_NAVIGATION')
  })
  page.on('pageerror', () => deny('PARTIAL_RENDER'))
  return {
    allow(route: string, query?: { name: string; value: string }) {
      if (blocked || pending || !scope.routes.includes(route)) throw new Error('OBSERVER_SCOPE')
      const url = new URL(route, scope.origin)
      if (url.origin !== scope.origin || url.pathname !== route) throw new Error('OBSERVER_SCOPE')
      if (query) {
        if (!scope.allowSearch || !/^(q|query|search|term|s)$/i.test(query.name)) throw new Error('OBSERVER_SCOPE')
        url.searchParams.set(query.name, query.value)
      }
      expected = url.href
      return expected
    },
    async settle() {
      // Permit the browser to enqueue native form/link navigation. Once disarmed no late request can
      // reach the site, including a timer-based navigation from a same-document interaction.
      if (expected !== null && !blocked) await new Promise(resolve => setTimeout(resolve, 180))
      expected = null
      if (pending) await pending.catch(() => undefined)
      pending = undefined
      if (uncertain) throw new Error('OBSERVER_EFFECT_UNCERTAIN')
    },
    disarm() {
      expected = null
    },
    get blocked() {
      return blocked
    },
    get ready() {
      return !blocked && !pending && !!loaded && page.url() === loaded && !page.isClosed()
    },
  }
}
