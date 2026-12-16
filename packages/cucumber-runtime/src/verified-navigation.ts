import { createHash } from 'node:crypto'
import { request as http, type Page, type Route } from 'playwright'

const searchKey = /^(q|query|search|term|s)$/i
const filterKey = /^(page|limit|offset|sort|orderBy|direction|filter|category|tag|topic|type|tab|view|lang|locale)$/i
const action =
  /^(delete|remove|logout|logoff|reset|submit|create|update|cancel|unsubscribe|subscribe|confirm|purchase|signout|destroy|approve|revoke|disable|enable|invite|send|add|join|leave|accept|reject|export|download|callback|grant|transfer|buy|pay|mutate|toggle|edit|write|save|clear|like|follow|unfollow|activate|deactivate|verify|redeem|archive|restore|publish|postback|register|upload|execute|run|charge|refund|checkout|cart|basket|optout)$/
const sensitive =
  /^(me|my|users?|members?|accounts?|profiles?|settings|security|private|admin|dashboard|passwords?|secrets?|tokens?|keys?|auth|oauth|sso|sessions?|login|signin|signup|billing|payments?|cards?|orders?|invoices?|wallet|banking|bank|financial|finance|transactions?|mail|inbox|messages?|chat|patients?|medical|health|records?|payroll|employees?|customers?|clients?|contacts?|addresses?|personal|confidential|credentials?|email|otp|passcode|people|authors?)$/

export const sensitivePathPattern = sensitive.source

// Check decoded path components, including camelCase and compound action names.
// A pass here alone never authorizes a request: origin, method and target must also match.
function readablePath(path: string, resource: boolean) {
  if (!path.startsWith('/') || path.includes('//') || path.length > 1024 || /%2f/i.test(path)) return false
  let decoded: string
  try {
    decoded = decodeURIComponent(path).normalize('NFKC')
  } catch {
    return false
  }
  if (!/^\/[\p{L}\p{N}\p{M} ._~()'!/-]*$/u.test(decoded) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(decoded)) return false
  const words = decoded
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
  return (
    (resource || !words.some(word => /^(api|redirect|\d{4,}|[0-9a-f]{8,})$/.test(word))) &&
    !words.some(word => word.split(/\d+/).some(part => action.test(part) || sensitive.test(part))) &&
    !/(?:sign|log)[^a-z0-9]*(?:in|up|out|off)|(?:opt|check)[-_ ]*out/i.test(decoded)
  )
}

export function publicReadPath(path: string): boolean {
  return readablePath(path, false)
}

type Interaction = {
  route: string
  query?: string
  destination?: string
  discoverNavigation?: boolean
  replayUrl?: string
  emptyMessage?: string
}

export function publicTerm(value: string) {
  return (
    /^[\p{L}\p{N}\p{M} ._~()'’–!?,:&+-]{0,80}$/u.test(value.normalize('NFKC')) &&
    !value
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some(word => sensitive.test(word) || /^\d{5,}$/.test(word))
  )
}

function publicParameters(url: URL, resource: boolean) {
  if (url.search.length > 1024) return false
  const keys = new Set<string>()
  for (const [key, value] of url.searchParams) {
    const name = key.toLowerCase()
    if (keys.has(name)) return false
    keys.add(name)
    if (
      resource &&
      /^(?:_rsc|v|ver|version|dpl|width|height|w|h|size|format)$/.test(key) &&
      /^[\w.-]{0,80}$/.test(value)
    )
      continue
    if (resource && url.pathname === '/_next/image' && key === 'url' && readablePath(value, true)) continue
    if (searchKey.test(key)) {
      if (!publicTerm(value)) return false
      continue
    }
    if (!filterKey.test(key)) return false
    if (!/^[\p{L}\p{N}\p{M} ._~()'!,-]{0,120}$/u.test(value)) return false
  }
  return true
}

export function publicControlDestination(value: string) {
  const url = URL.parse(value, 'https://journey.invalid')
  return (
    !!url &&
    value === url.pathname + url.search + url.hash &&
    publicReadPath(url.pathname) &&
    publicParameters(url, false) &&
    ![...url.searchParams.keys()].some(key => searchKey.test(key)) &&
    (!url.hash || publicReadPath('/' + url.hash.slice(1)))
  )
}

// Called after the ordinary route and query checks. A filter-only navigation
// cannot corroborate search results even if it shows a similar empty message.
function carriesQuery(url: URL, query: string) {
  if ([...url.searchParams].some(([key, value]) => searchKey.test(key) && value === query)) return true
  if (!/^\/search\/[^/]+\/?$/.test(url.pathname)) return false
  try {
    return decodeURIComponent(url.pathname.split('/')[2]) === query
  } catch {
    return false
  }
}

// Accept only an explicit rendered root signal. Strings in translations,
// scripts and unrelated component data are not evidence of empty results.
function renderedEmptyMessage(body: Buffer, message: string) {
  if (body.length > 65536) return false
  const line = body.toString('utf8').trim()
  if (!line.startsWith('0:')) return false
  try {
    const node = JSON.parse(line.slice(2))
    return (
      Array.isArray(node) &&
      node[0] === '$' &&
      /^(h[1-6]|p|output)$/.test(node[1]) &&
      node[3]?.children === message &&
      Object.keys(node[3]).length === 1
    )
  } catch {
    return false
  }
}

function matchesInteraction(url: URL, input: Interaction) {
  if (!publicParameters(url, false)) return false
  if (url.hash && !publicReadPath('/' + url.hash.slice(1))) return false
  const terms = [...url.searchParams].filter(([key]) => searchKey.test(key))
  if (terms.length && (terms.length !== 1 || terms[0][1] !== input.query)) return false
  if (input.replayUrl !== undefined && url.pathname + url.search + url.hash !== input.replayUrl) return false
  if (input.destination !== undefined && input.query === undefined)
    return url.pathname + url.search + url.hash === input.destination
  if (input.destination !== undefined)
    return (
      url.pathname === input.destination &&
      !url.hash &&
      (input.query === undefined ? !url.search : terms.length === 1 && url.searchParams.size === 1)
    )
  // The single encoded segment is approved search data, not another action path.
  if (input.query && /^\/search\/[^/]+\/?$/.test(url.pathname)) {
    try {
      return decodeURIComponent(url.pathname.split('/')[2]) === input.query
    } catch {
      return false
    }
  }
  if (url.pathname === input.route) return true
  if (!input.query) return !!input.discoverNavigation && publicReadPath(url.pathname)
  return /^\/search\/?$/.test(url.pathname) && terms.length === 1
}

// Rebuild only the bounded Next flight protocol fields. In particular, a page may
// supply arbitrary Accept, Next-Action, authorization and cookie values.
function flightHeaders(headers: Record<string, string>, from: string) {
  const safe: Record<string, string> = { rsc: '1', accept: 'text/x-component' }
  if (headers['next-url'] === from) safe['next-url'] = from
  const tree = headers['next-router-state-tree']
  if (!tree || tree.length > 8192) return safe
  function valid(node: unknown, depth: number): boolean {
    if (!Array.isArray(node) || node.length < 2 || node.length > 5 || depth > 24) return false
    const [segment, children, refresh, marker, hints] = node
    const name = (value: unknown): value is string => typeof value === 'string' && /^[\w.()~-]{0,128}$/.test(value)
    const onPath = (value: unknown) => name(value) && from.split('/').includes(value)
    return (
      (onPath(segment) ||
        (typeof segment === 'string' && /^(?:__PAGE__|__DEFAULT__|\([\w-]{1,64}\))$/.test(segment)) ||
        (Array.isArray(segment) &&
          segment.length === 4 &&
          name(segment[0]) &&
          onPath(segment[1]) &&
          ['d', 'c', 'oc', 'di', 'ci'].includes(segment[2]) &&
          segment[3] === null)) &&
      !!children &&
      typeof children === 'object' &&
      !Array.isArray(children) &&
      Object.entries(children).every(([key, child]) => /^[a-zA-Z][\w-]{0,63}$/.test(key) && valid(child, depth + 1)) &&
      refresh == null &&
      (marker == null || ['refetch', 'refresh', 'inside-shared-layout'].includes(marker)) &&
      (hints == null || typeof hints === 'boolean' || Number.isSafeInteger(hints))
    )
  }
  try {
    const node: unknown = JSON.parse(decodeURIComponent(tree))
    if (valid(node, 0)) safe['next-router-state-tree'] = encodeURIComponent(JSON.stringify(node))
  } catch {
    // A missing tree asks Next for a full response.
  }
  return safe
}

/** Authorize one exact main-document GET at a time. Browser redirect handling is never given the next hop.
 * Keep this guard installed until the caller closes the dedicated browser, including on checkpoint errors.
 */
export async function guardVerifiedPage(
  page: Page,
  scope: { origin: string; routes: string[]; allowSearch: boolean; loadResources?: boolean },
  // Passive reads can report partial renders. Interactive checks require scripts, styles and data.
  onPartialRender?: (reason: string) => void,
  readDocument?: (url: string) => Promise<import('playwright').APIResponse>,
) {
  if (readDocument && !onPartialRender) throw new Error('OBSERVER_SCOPE')
  if (onPartialRender && (scope.allowSearch || !scope.loadResources)) throw new Error('OBSERVER_SCOPE')
  const context = page.context()
  if (page.url() !== 'about:blank' || context.pages().length !== 1) throw new Error('OBSERVER_REQUIRES_FRESH_CONTEXT')
  let expected: string | null = null
  let loaded: string | null = null
  let interaction: (Interaction & { until: number; flight?: string }) | undefined
  let watching: { url: string; until: number; resultUrl?: string } | undefined
  // A debounced suggestion can retry against the new route, even before
  // pushState commits. Keep only an ephemeral fingerprint, never its payload.
  let suggestion: { fingerprint: string; until: number; from: string; to?: string } | undefined
  let suppressed = false
  let confirmedEmptyUrl: string | undefined
  let blocked: string | null = null
  let pending: Promise<void> | undefined
  let uncertain = false
  const resources = new Set<Promise<void>>()
  let remaining = 160
  let bytesLeft = 32 * 1024 * 1024
  const resourceKinds = new Set(['script', 'stylesheet', 'image', 'font', 'fetch', 'xhr', 'media'])
  // Only page-initiated reads. Never forward cookies, authorization, arbitrary headers or redirects.
  async function resource(
    route: Route,
    headersToSend: Record<string, string>,
    result?: { url: string; message: string },
  ) {
    const request = route.request()
    const client = await http.newContext()
    try {
      const response = await client.get(request.url(), {
        headers: headersToSend,
        timeout: 5000,
        maxRedirects: 0,
        maxRetries: 0,
      })
      const headers = response.headers()
      if (
        !response.ok() ||
        response.url() !== request.url() ||
        headers.refresh ||
        /attachment/i.test(headers['content-disposition'] ?? '') ||
        Number(headers['content-length']) > bytesLeft
      )
        throw new Error('RESOURCE_UNAVAILABLE')
      const body = await response.body()
      // A failed suggestion cannot establish absence. Require the actual GET
      // response for the destination to corroborate the displayed empty state.
      if (
        result &&
        /^text\/x-component\b/i.test(headers['content-type'] ?? '') &&
        renderedEmptyMessage(body, result.message)
      )
        confirmedEmptyUrl = result.url
      bytesLeft -= body.length
      if (bytesLeft < 0) throw new Error('RESOURCE_LIMIT')
      await route.fulfill({
        status: response.status(),
        body,
        headers: {
          'content-type': headers['content-type'] ?? 'application/octet-stream',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    } finally {
      await client.dispose()
    }
  }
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
  function authorized(url: URL) {
    return (
      interaction &&
      Date.now() <= interaction.until &&
      url.origin === scope.origin &&
      !url.username &&
      !url.password &&
      matchesInteraction(url, interaction) &&
      (!interaction.flight || interaction.flight === url.pathname + '?' + url.searchParams.toString())
    )
  }
  async function handle(route: Route) {
    const request = route.request()
    if (
      !blocked &&
      (watching || suggestion) &&
      request.method() === 'POST' &&
      request.resourceType() === 'fetch' &&
      request.frame() === page.mainFrame() &&
      !request.redirectedFrom() &&
      request.headers()['next-action']
    ) {
      const fingerprint = createHash('sha256')
        .update(request.headers()['next-action'])
        .update('\0')
        .update(request.postDataBuffer() ?? '')
        .digest('hex')
      const first =
        !suggestion &&
        watching &&
        Date.now() <= watching.until &&
        request.url() === watching.url &&
        loaded === watching.url
      const duplicate =
        suggestion &&
        Date.now() <= suggestion.until &&
        suggestion.fingerprint === fingerprint &&
        (request.url() === suggestion.from || request.url() === suggestion.to)
      if (first || duplicate) {
        if (first && watching && !suggestion)
          suggestion = { fingerprint, until: watching.until, from: watching.url, to: watching.resultUrl }
        suppressed = true
        await route.abort('blockedbyclient')
        return
      }
    }
    if (scope.loadResources && loaded && !blocked && resourceKinds.has(request.resourceType())) {
      const url = new URL(request.url())
      if (
        request.method() === 'GET' &&
        !request.redirectedFrom() &&
        request.frame() === page.mainFrame() &&
        url.origin === scope.origin &&
        !url.username &&
        !url.password
      ) {
        // Skip speculative Next routes before charging the page's resource budget.
        // A navigation or ordinary RSC data read must still pass the normal guard.
        const headers = request.headers()
        const kind = request.resourceType()
        if (
          kind === 'fetch' &&
          headers.rsc === '1' &&
          ['1', '2', '3'].includes(headers['next-router-prefetch']) &&
          (headers['next-router-segment-prefetch'] || headers['next-router-state-tree'])
        ) {
          await route.abort('blockedbyclient')
          return
        }
        const required = requiredForVisibility(kind)
        const flight = kind === 'fetch' && headers.rsc === '1'
        const bundle =
          (kind === 'script' || kind === 'stylesheet') &&
          /^\/(?:(?:_next\/static|assets|static)\/[\w./%()-]+|client|app|main|bundle)\.(?:m?js|css)$/.test(
            url.pathname,
          ) &&
          !/%2f|%5c/i.test(url.pathname)
        if (
          (!bundle && !readablePath(url.pathname, true) && !(flight && interaction)) ||
          !publicParameters(url, true)
        ) {
          if (required) deny('UNAPPROVED_REQUEST')
          else onPartialRender?.(kind)
          await route.abort('blockedbyclient')
          return
        }
        let outgoing: Record<string, string> = { accept: '*/*' }
        if (flight && interaction) {
          url.searchParams.delete('_rsc')
          if (!authorized(url)) {
            deny('UNAPPROVED_REQUEST')
            await route.abort('blockedbyclient')
            return
          }
          interaction.flight = url.pathname + '?' + url.searchParams.toString()
          outgoing = flightHeaders(headers, interaction.route)
          if (watching && interaction.query && loaded === watching.url && carriesQuery(url, interaction.query)) {
            watching.resultUrl = url.href
            if (suggestion) suggestion.to = url.href
          }
        }
        if (remaining <= 0 || resources.size >= 48) {
          if (required) deny('RESOURCE_LIMIT')
          else onPartialRender?.(kind)
          await route.abort('blockedbyclient')
          return
        }
        remaining--
        const result =
          flight &&
          interaction?.emptyMessage &&
          interaction.query &&
          url.href !== loaded &&
          carriesQuery(url, interaction.query)
            ? { url: url.href, message: interaction.emptyMessage }
            : undefined
        const read = resource(route, outgoing, result).catch(async () => {
          if (onPartialRender) onPartialRender(['xhr', 'fetch'].includes(kind) ? 'data' : kind)
          else if (required) deny('RESOURCE_UNAVAILABLE')
          await route.abort().catch(() => undefined)
        })
        resources.add(read)
        try {
          await read
        } finally {
          resources.delete(read)
        }
        return
      }
    }
    if (
      blocked ||
      request.method() !== 'GET' ||
      request.resourceType() !== 'document' ||
      request.frame() !== page.mainFrame() ||
      request.redirectedFrom() ||
      (request.url() !== expected && !authorized(new URL(request.url())))
    ) {
      deny('UNAPPROVED_REQUEST')
      await route.abort()
      return
    }
    const fresh = !!expected
    interaction = undefined
    expected = null
    // Reserve synchronously, before even opening the private HTTP client. A second denied request
    // cannot finish or overwrite this particular dispatch.
    pending = dispatch(route, fresh)
    await pending
  }
  async function dispatch(route: Route, fresh: boolean) {
    const request = route.request()
    // Only a project-approved passive exploration can supply a scoped document reader.
    // An isolated, one-request cookie jar also prevents a target's Set-Cookie response or page script
    // from granting access to a subsequent design observation.
    let signedResponse: import('playwright').APIResponse | undefined
    const client = await http.newContext({ extraHTTPHeaders: { 'accept-language': 'en-US' } })
    try {
      uncertain = true
      const response = readDocument
        ? (signedResponse = await readDocument(request.url()))
        : await client.get(request.url(), {
            headers: { accept: 'text/html' },
            timeout: onPartialRender ? 12000 : 5000,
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
        const redirect = response.status() >= 300 && response.status() < 400
        const destination = redirect && headers.location ? URL.parse(headers.location, scope.origin) : null
        const signIn = readOnlyLoginChallenge(response.status(), destination?.pathname)
        deny(onPartialRender && signIn ? 'SIGN_IN_REQUIRED' : redirect ? 'REDIRECT_BLOCKED' : 'DOCUMENT_UNAVAILABLE')
        await route.abort()
        return
      }
      // Intersect with the site's policy. Route interception independently enforces origin and method.
      const policy = scope.loadResources
        ? "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-src 'none'; worker-src 'none'"
        : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-src 'none'; worker-src 'none'; connect-src 'none'"
      const body = await response.body()
      if (body.length > 2_000_000) {
        deny('DOCUMENT_LIMIT')
        await route.abort()
        return
      }
      if (fresh) suppressed = false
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
      await signedResponse?.dispose()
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
    if (frame !== page.mainFrame()) return deny('UNEXPECTED_NAVIGATION')
    if (frame.url() === loaded) return
    if (!authorized(new URL(frame.url()))) return deny('UNEXPECTED_NAVIGATION')
    loaded = frame.url()
    interaction = undefined
  })
  page.on('pageerror', () => (onPartialRender ? onPartialRender('render') : deny('PARTIAL_RENDER')))
  function currentPage() {
    if (
      !scope.allowSearch ||
      blocked ||
      pending ||
      expected ||
      interaction ||
      !loaded ||
      page.url() !== loaded ||
      page.isClosed()
    )
      throw new Error('OBSERVER_SCOPE')
    return loaded
  }
  return {
    watchInput() {
      watching = { url: currentPage(), until: Date.now() + 5000 }
    },
    interact(input: Interaction) {
      const current = new URL(currentPage())
      if (
        current.pathname !== input.route ||
        (input.destination !== undefined &&
          !(input.query === undefined
            ? publicControlDestination(input.destination)
            : publicReadPath(input.destination))) ||
        (input.query !== undefined && !publicTerm(input.query))
      )
        throw new Error('OBSERVER_SCOPE')
      interaction = { ...input, until: Date.now() + 5000 }
    },
    allow(route: string, query?: { name: string; value: string }) {
      if (
        blocked ||
        pending ||
        interaction ||
        !scope.routes.includes(route) ||
        (scope.allowSearch && !publicReadPath(route))
      )
        throw new Error('OBSERVER_SCOPE')
      const url = new URL(route, scope.origin)
      if (url.origin !== scope.origin || url.pathname !== route) throw new Error('OBSERVER_SCOPE')
      if (query) {
        if (!scope.allowSearch || !searchKey.test(query.name)) throw new Error('OBSERVER_SCOPE')
        url.searchParams.set(query.name, query.value)
      }
      watching = undefined
      suggestion = undefined
      confirmedEmptyUrl = undefined
      expected = url.href
      return expected
    },
    async settle() {
      // Permit the browser to enqueue native form/link navigation. Once disarmed no late request can
      // reach the site, including a timer-based navigation from a same-document interaction.
      if (expected !== null && !blocked) await new Promise(resolve => setTimeout(resolve, 180))
      let until = Date.now() + 700
      while (interaction && !blocked && Date.now() < interaction.until && (resources.size || Date.now() < until)) {
        if (resources.size) until = Math.max(until, Date.now() + 180)
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      interaction = undefined
      expected = null
      if (pending) await pending.catch(() => undefined)
      pending = undefined
      const deadline = Date.now() + 5500
      while (!blocked && resources.size && Date.now() < deadline) await Promise.race(resources)
      if (resources.size) deny('RESOURCE_LIMIT')
      if (uncertain) throw new Error('OBSERVER_EFFECT_UNCERTAIN')
    },
    disarm() {
      expected = null
      interaction = undefined
      watching = undefined
    },
    get confirmedEmpty() {
      return !!confirmedEmptyUrl && confirmedEmptyUrl === loaded && loaded === page.url() && !blocked
    },
    get suppressed() {
      return suppressed
    },
    get blocked() {
      return blocked
    },
    get ready() {
      return !blocked && !pending && !resources.size && !!loaded && page.url() === loaded && !page.isClosed()
    },
  }
}

export function requiredForVisibility(reason: string) {
  return !['image', 'font', 'media'].includes(reason)
}

export function readOnlyLoginChallenge(status: number, path?: string) {
  return (
    status === 401 ||
    (status >= 300 && status < 400 && !!path && /\/(?:sign[-_]?in|log[-_]?in|authenticate|sso)(?:\/|$)/i.test(path))
  )
}
