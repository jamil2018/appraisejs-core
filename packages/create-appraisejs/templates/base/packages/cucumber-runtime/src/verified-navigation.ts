import { createHash } from 'node:crypto'
import { parse } from '@babel/parser'
import { traverseFast } from '@babel/types'
import { request as http, type APIRequestContext, type Page, type Route } from 'playwright'
import { type PermissionAnswer, type PermissionRequest } from './sensitive-actions.ts'

const searchKey = /^(q|query|search|term|s|keyword|keywords|searchTerm|searchQuery|text|find)$/i
const action =
  /^(delete|remove|logout|logoff|reset|submit|create|update|cancel|unsubscribe|subscribe|confirm|purchase|signout|destroy|approve|revoke|disable|enable|invite|send|add|join|leave|accept|reject|export|download|callback|grant|transfer|buy|pay|mutate|toggle|edit|write|save|clear|like|follow|unfollow|activate|deactivate|verify|redeem|archive|restore|publish|postback|register|upload|execute|run|charge|refund|checkout|cart|basket|optout|reserve|reply|comment|share|block|mute|connect|disconnect|merge|deploy|install|notify|notifications?|track|donate|vote|rate|favorite|bookmark|upvote|downvote|erase|change|apply|unpublish|unlike|modify|consent)$/
const sensitive =
  /^(me|my|users?|members?|accounts?|profiles?|settings|security|private|admin|dashboard|passwords?|secrets?|tokens?|keys?|auth|oauth|sso|sessions?|login|signin|signup|billing|payments?|cards?|orders?|invoices?|wallet|banking|bank|financial|finance|transactions?|mail|inbox|messages?|chat|patients?|medical|health|records?|payroll|employees?|customers?|clients?|contacts?|addresses?|personal|confidential|credentials?|email|otp|passcode|people|authors?)$/

export const sensitivePathPattern = sensitive.source

// Check decoded path components, including camelCase and compound action names.
// A pass here alone never authorizes a request: origin, method and target must also match.
export function actionPath(decoded: string, includeCheckout = true) {
  const words = decoded
    .normalize('NFKC')
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z]+/)
  return (
    words.some(word => action.test(word) && (includeCheckout || !['checkout', 'cart', 'basket'].includes(word))) ||
    /(?:sign|log)[^a-z0-9]*(?:out|off)|opt[-_ ]*out/i.test(decoded)
  )
}
function readablePath(path: string, resource = false) {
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
    (resource || !words.includes('redirect')) &&
    !actionPath(decoded) &&
    !words.some(word => word.split(/\d+/).some(part => sensitive.test(part))) &&
    !/(?:sign|log)[^a-z0-9]*(?:in|up|out|off)|(?:opt|check)[-_ ]*out/i.test(decoded)
  )
}

export function publicReadPath(path: string): boolean {
  return readablePath(path)
}

// Initial unfiltered page only. Never relay arbitrary action arguments or a caller's filters.
const listingName = /^(?:get|list)Paginated(?:Posts|Articles|Products|Items)$/
function listingBody(raw: Buffer | null) {
  if (!raw || raw.length > 512) return
  try {
    const [params] = JSON.parse(raw.toString())
    if (!params || params.page !== 1 || !Number.isInteger(params.limit) || params.limit < 1 || params.limit > 50) return
    const defaults: Record<string, unknown> = {
      page: 1,
      limit: params.limit,
      q: '$undefined',
      categories: [],
      tag: '$undefined',
      authors: [],
      sort: 'newest',
    }
    const clean = JSON.stringify([
      Object.fromEntries(Object.keys(params).map(k => [k, Object.hasOwn(defaults, k) ? defaults[k] : undefined])),
    ])
    if (raw.equals(Buffer.from(clean))) return clean
  } catch {
    return
  }
}

const searchOperation = /^(?:search|find|suggest|autocomplete|lookup|query|typeahead)(?:[A-Z][a-z0-9]+|_[a-z]+)*$/
const searchEndpoint = /\/(?:search|find|suggestions?|suggest|autocomplete|lookup|query|typeahead)\/?$/i

// Next action IDs are build artifacts. Resolve literal client references only from
// scripts delivered to this document, never from a saved check or browser headers.
type ReadAction = false | 'search' | 'listing'
function indexSearchActions(body: Buffer, actions: Map<string, ReadAction>) {
  if (body.length > 2_000_000 || !body.includes('createServerReference')) return
  const references: [string, ReadAction][] = []
  try {
    traverseFast(parse(body.toString('utf8'), { sourceType: 'unambiguous' }), node => {
      if (node.type !== 'CallExpression') return
      const fn = node.callee.type === 'SequenceExpression' ? node.callee.expressions.at(-1) : node.callee
      const name = fn?.type === 'MemberExpression' && !fn.computed ? fn.property : fn
      if (name?.type !== 'Identifier' || name.name !== 'createServerReference') return
      const [id, call, bound, source, label] = node.arguments
      if (id?.type !== 'StringLiteral' || !/^[a-f0-9]{40,64}$/.test(id.value)) return
      references.push([
        id.value,
        node.arguments.length === 5 &&
        fn?.type === 'MemberExpression' &&
        fn.object.type === 'Identifier' &&
        call?.type === 'MemberExpression' &&
        !call.computed &&
        call.object.type === 'Identifier' &&
        call.object.name === fn.object.name &&
        call.property.type === 'Identifier' &&
        call.property.name === 'callServer' &&
        bound?.type === 'UnaryExpression' &&
        bound.operator === 'void' &&
        source?.type === 'MemberExpression' &&
        !source.computed &&
        source.object.type === 'Identifier' &&
        source.object.name === fn.object.name &&
        source.property.type === 'Identifier' &&
        source.property.name === 'findSourceMapURL' &&
        label?.type === 'StringLiteral' &&
        (searchOperation.test(label.value) || listingName.test(label.value)) &&
        !/(?:And|Then|_and|_then)(?:[A-Z_]|$)/.test(label.value) &&
        publicReadPath('/' + label.value)
          ? listingName.test(label.value)
            ? 'listing'
            : 'search'
          : false,
      ])
    })
  } catch {
    return
  }
  for (const [id, read] of references) actions.set(id, actions.has(id) && actions.get(id) !== read ? false : read)
}

// Accept exactly one search parameter. Reconstruct the outgoing body so duplicate
// keys, extra arguments and method overrides cannot ride along with a search.
function searchPayload(contentType: string, data: Buffer | null, query: string) {
  if (!data || data.length > 2048) return
  const body = data.toString('utf8')
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (mime === 'application/json') {
    const match = /^\s*\{\s*"([a-z]+)"\s*:\s*("(?:[^"\\]|\\.)*")\s*\}\s*$/i.exec(body)
    if (!match || !searchKey.test(match[1])) return
    try {
      if (JSON.parse(match[2]) === query) return { mime, body: JSON.stringify({ [match[1]]: query }) }
    } catch {
      return
    }
  }
  if (mime === 'application/x-www-form-urlencoded') {
    const params = new URLSearchParams(body)
    const [[key, value] = []] = params
    if (params.size === 1 && key && searchKey.test(key) && value === query) return { mime, body: params.toString() }
  }
}

export type PendingEffect = { method: string; path: string; digest: string }

/** Data formats a person can read in full before allowing a request. */
const reviewableBody =
  /^(?:application\/json|application\/x-www-form-urlencoded|text\/plain)(?:\s*;\s*charset=utf-8)?$/i
const secretText =
  /secret|token|passw|passcode|credential|oauth|session|api[-_]?key|card[-_ ]?num|\bcvv?\b|[\w-]{64}|\d{15}/i

type Interaction = {
  /** The control being used. A request that would change data is then held, or sent once a person allows it. */
  control?: string
  /** The control's name suggests a change, so even its reads need the same review. */
  sensitive?: boolean
  /** A person allowed a change, so the page may open its result, such as the cart. */
  changed?: boolean
  route: string
  query?: string
  keyboardSearch?: true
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

/** Whether a page may read this address while it opens. Its names can be private, but a command stays unsent. */
function backgroundRead(url: URL) {
  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname + ' ' + url.search.replace(/\+/g, ' '))
  } catch {
    return false
  }
  return (
    url.href.length <= 4096 &&
    !actionPath(url.pathname, false) &&
    !/\bmutation\b/i.test(decoded) &&
    // A command can hide in an address, as in ?do=delete. A longer value is content, such as a title.
    ![...url.searchParams].some(
      ([key, value]) =>
        /^_?(?:action|cmd|command|method|operation|intent)$/i.test(key) ||
        actionPath('/' + key, false) ||
        (/^[\w-]{1,24}$/.test(value) && actionPath('/' + value, false)),
    )
  )
}

/** Visit counters and error reports. Nothing on the page depends on them. */
const telemetry =
  /(?:^|[^a-z])(?:track|tracking|analytics|collect|events?|logs?|logging|metrics?|beacon|telemetry|visits?|views?|pageviews?|impressions?|stats|ping|rum|vitals|sentry|envelope)(?:$|[^a-z])/i

/** A GraphQL query sends its question as a POST, and the text says whether it could change anything. */
function graphqlRead(request: { url: string; contentType: string; body: Buffer | null }) {
  const { url, contentType, body } = request
  if (!/\/graphql\/?$/i.test(new URL(url).pathname) || !/^application\/json\b/i.test(contentType)) return
  if (!body || body.length > 16384) return
  try {
    const payload = JSON.parse(body.toString('utf8'))
    const { query, ...rest } = payload
    if (
      typeof query !== 'string' ||
      !/^\s*(?:query\b|\{|fragment\b|#)/.test(query) ||
      /\b(?:mutation|subscription)\b/i.test(query) ||
      Object.keys(rest).some(key => !['variables', 'operationName', 'extensions'].includes(key))
    )
      return
    // Reconstruct the body, so a repeated key cannot carry a second operation.
    return JSON.stringify(payload)
  } catch {
    return
  }
}

function publicParameters(url: URL, resource: boolean) {
  if (url.search.length > 1024) return false
  const keys = new Set<string>()
  for (const [key, value] of url.searchParams) {
    const name = key.toLowerCase()
    if (keys.has(name) && searchKey.test(name)) return false
    keys.add(name)
    if (
      resource &&
      /^(?:_rsc|v|ver|version|dpl|width|height|w|h|size|format)$/.test(key) &&
      /^[\w.-]{0,80}$/.test(value)
    )
      continue
    if (resource && url.pathname === '/_next/image' && key === 'url' && readablePath(value)) continue
    if (searchKey.test(key)) {
      if (!publicTerm(value)) return false
      continue
    }
    // Let applications name their own filters, facets, pagination and cache keys.
    // A GET can still carry a command, a redirect or private information.
    if (
      !/^[\w.-]{1,80}$/.test(key) ||
      !readablePath('/' + key) ||
      /^(?:action|cmd|command|method|operation|intent|redirect|returnTo|callback|url|code|signature|sig|accessToken|apiKey)$/i.test(
        key.replace(/[._-]/g, ''),
      ) ||
      !/^[\p{L}\p{N}\p{M} ._~()'!,+-]{0,256}$/u.test(value) ||
      !readablePath('/' + value)
    )
      return false
  }
  return true
}

// A plain link can open a cart to read it. Its address is still never public for searches, typing or requests, and
// a checkout, a cart command such as /cart/add, or an address with parameters stays protected.
function cartPage(url: URL) {
  const path = /^(.*)\/(?:(?:shopping|my|view)[-_]?)?(?:cart|basket)\/?$/i.exec(url.pathname)
  return !!path && !url.search && !url.hash && publicReadPath(path[1] || '/')
}

// Shops confirm an order on pages such as /checkout/success or /orders/1042.
const confirmationPage =
  /^(?:\/[\w-]{1,40})?\/(?:checkout|orders?|payments?|bookings?|purchase|thank[-_]?you|confirmation|receipts?)(?:\/[\w-]{1,64}){0,3}\/?$/i

/** Where a page may go after a person allowed a change: a public page, the cart, or a page that confirms it. */
export function changeResultPage(url: URL) {
  if (url.hash || !url.pathname) return false
  if (cartPage(url)) return true
  return (publicReadPath(url.pathname) || confirmationPage.test(url.pathname)) && publicParameters(url, false)
}

export function publicControlDestination(value: string) {
  const url = URL.parse(value, 'https://journey.invalid')
  return (
    !!url &&
    value === url.pathname + url.search + url.hash &&
    (publicReadPath(url.pathname) || cartPage(url)) &&
    publicParameters(url, false) &&
    (!url.hash || publicReadPath('/' + url.hash.slice(1)))
  )
}

function searchSegment(path: string) {
  const match = /^(.*\/(?:search|find|results|lookup|query))\/([^/]+)\/?$/i.exec(path)
  return match && publicReadPath(match[1]) ? match[2] : undefined
}

// Replace only the pinned search value. Retain the exact bytes of all other
// parameters. The navigation guard still authorizes the resulting request.
export function bindSearchDestination(path: string, prior: string, current: string) {
  if (prior === current) return path
  const url = new URL(path, 'https://scope.invalid')
  if (
    url.origin !== 'https://scope.invalid' ||
    path !== url.pathname + url.search + url.hash ||
    path.startsWith('//') ||
    !publicTerm(current)
  )
    throw new Error('OBSERVER_SCOPE')
  const segment = searchSegment(url.pathname)
  if (segment && !url.search && !url.hash && decodeURIComponent(segment) === prior && !/^\.{1,2}$/.test(current)) {
    const index = url.pathname.lastIndexOf(segment)
    return url.pathname.slice(0, index) + encodeURIComponent(current) + url.pathname.slice(index + segment.length)
  }
  const terms = [...url.searchParams].filter(([key]) => searchKey.test(key))
  if (terms.length !== 1 || terms[0][1] !== prior) return path
  const parts = url.search.slice(1).split('&')
  const index = parts.findIndex(part => new URLSearchParams(part).get(terms[0][0]) === prior)
  if (index < 0) throw new Error('OBSERVER_SCOPE')
  const prefix = parts[index].slice(0, parts[index].indexOf('=') + 1)
  const value = parts[index].slice(prefix.length)
  parts[index] =
    prefix +
    (value.includes('+') || /%2[1789]|%7E/i.test(value)
      ? new URLSearchParams({ q: current }).toString().slice(2)
      : encodeURIComponent(current))
  return url.pathname + '?' + parts.join('&') + url.hash
}

function matchesSearchSegment(url: URL, input: Interaction) {
  const { query } = input
  if (!query) return false
  const encoded = searchSegment(url.pathname)
  if (!encoded) return false
  try {
    const segment = decodeURIComponent(encoded)
    if (segment === query) return true
    // A keyboard search can trim the field before encoding its result path.
    // Keep the input exact, and never apply this to form data, filters or other paths.
    return (
      !!input.keyboardSearch &&
      !url.search &&
      !url.hash &&
      segment.trim() === segment &&
      segment + ' ' === query &&
      publicReadPath(url.pathname)
    )
  } catch {
    return false
  }
}

// A filter-only navigation cannot corroborate an empty search result.
function carriesQuery(url: URL, input: Interaction) {
  return (
    matchesSearchSegment(url, input) ||
    [...url.searchParams].some(([key, value]) => searchKey.test(key) && value === input.query)
  )
}

// Next can send a search component with data, leaving presentation to the client.
// The component, query, destination, visible count and message must all agree.
function emptySearchResponse(body: Buffer, url: string) {
  if (body.length > 65536) return false
  const segment = searchSegment(new URL(url).pathname)
  if (!segment) return false
  const rows = body.toString('utf8').split('\n')
  const roots = rows.filter(line => line.startsWith('0:'))
  if (roots.length !== 1) return false
  let found = false
  for (const line of rows) {
    if (!/^[\da-f]+:\["\$","\$L[\da-f]+",/.test(line)) continue
    try {
      const props = JSON.parse(line.slice(line.indexOf(':') + 1))[3]
      if (typeof props?.searchQuery !== 'string' || !('results' in props)) continue
      const id = line.slice(0, line.indexOf(':'))
      if (!roots[0].includes('"$L' + id + '"') && !roots[0].includes('"$' + id + '"')) return false
      if (
        found ||
        ![segment, decodeURIComponent(segment)].includes(props.searchQuery) ||
        !Array.isArray(props.results) ||
        props.results.length
      )
        return false
      found = true
    } catch {
      return false
    }
  }
  return found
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
  if (input.destination !== undefined && input.query === undefined)
    return (
      url.pathname + url.search + url.hash === input.destination &&
      (input.replayUrl === undefined || input.destination === input.replayUrl)
    )
  const terms = [...url.searchParams].filter(([key]) => searchKey.test(key))
  if (terms.length && (terms.length !== 1 || terms[0][1] !== input.query)) return false
  if (input.replayUrl !== undefined && url.pathname + url.search + url.hash !== input.replayUrl) return false
  if (input.destination !== undefined)
    return (
      url.pathname === input.destination &&
      !url.hash &&
      (input.query === undefined ? !url.search : terms.length === 1 && url.searchParams.size === 1)
    )
  // The single encoded segment is approved search data, not another action path.
  if (input.query && searchSegment(url.pathname)) {
    return matchesSearchSegment(url, input)
  }
  if (url.pathname === input.route) return true
  if (!input.query)
    return !!input.discoverNavigation && (publicReadPath(url.pathname) || (!!input.changed && changeResultPage(url)))
  return publicReadPath(url.pathname) && terms.length === 1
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
  scope: {
    origin: string
    routes: string[]
    allowSearch: boolean
    publicExamples?: boolean
    loadResources?: boolean
    /** Asks a person about one exact request. Without it, a change is recorded and never sent. */
    ask?: (request: PermissionRequest) => Promise<PermissionAnswer>
  },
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
  let watching: { url: string; until: number; resultUrl?: string; query?: string; field?: string } | undefined
  // A debounced suggestion can retry against the new route, even before
  // pushState commits. Keep only an ephemeral fingerprint, never its payload.
  let suggestion: { fingerprint: string; until: number; from: string; to?: string } | undefined
  let suppressed = false
  let confirmedEmptyUrl: string | undefined
  let emptyListUrl: string | undefined
  let receivedSearchList = false
  let actions = new Map<string, ReadAction>()
  const listings = scope.publicExamples === true && !scope.ask
  let listed = false
  let sentSearch = false
  let followUpUrl: string | undefined
  let blocked: string | null = null
  let pendingEffect: PendingEffect | undefined
  let redirect: string | undefined
  let held = false
  let interrupted = false
  const asked = new Set<string>()
  let asking: Promise<PermissionAnswer> | undefined
  let effectUncertain = false
  // A test that may change data needs the site to recognize its own visitor afterwards. The visitor starts
  // signed out, belongs to this one page and is discarded with it. Every other check stays free of cookies.
  const visitor = scope.ask && (await http.newContext({ extraHTTPHeaders: { 'accept-language': 'en-US' } }))
  if (visitor) page.once('close', () => void visitor.dispose().catch(() => undefined))
  const openClient = async () =>
    visitor ?? (await http.newContext({ extraHTTPHeaders: { 'accept-language': 'en-US' } }))
  const closeClient = async (client: APIRequestContext) => {
    if (client !== visitor) await client.dispose()
  }
  let pending: Promise<void> | undefined
  let uncertain = false
  const resources = new Set<Promise<void>>()
  // A development server sends every module separately, so an ordinary page can need hundreds of files.
  let remaining = 1200
  let bytesLeft = 96 * 1024 * 1024
  const resourceKinds = new Set(['script', 'stylesheet', 'image', 'font', 'fetch', 'xhr', 'media'])
  // Only page-initiated reads. Never forward cookies, authorization, arbitrary headers or redirects.
  async function resource(
    route: Route,
    headersToSend: Record<string, string>,
    result?: { url: string; message?: string },
    searchBody?: string,
    // While a page opens, a refusal such as “not signed in” is an ordinary answer that the page handles.
    refusals = false,
    listing = false,
  ) {
    const request = route.request()
    const documentActions = actions
    const client = await openClient()
    try {
      const response = await client.fetch(request.url(), {
        method: request.method(),
        ...(searchBody && { data: searchBody }),
        headers: headersToSend,
        timeout: 5000,
        maxRedirects: 0,
        maxRetries: 0,
      })
      const headers = response.headers()
      const refused = refusals && response.status() >= 400 && response.status() < 500
      if (refused) interrupted = true
      if (
        (!response.ok() && !refused) ||
        response.url() !== request.url() ||
        headers.refresh ||
        /attachment/i.test(headers['content-disposition'] ?? '') ||
        Number(headers['content-length']) > bytesLeft
      )
        throw new Error('RESOURCE_UNAVAILABLE')
      const body = await response.body()
      if (
        searchBody &&
        headersToSend['next-action'] &&
        (!/^text\/x-component\b/i.test(headers['content-type'] ?? '') ||
          headers['x-action-redirect'] ||
          (headers['x-action-revalidated'] && headers['x-action-revalidated'] !== '[[],0,0]') ||
          !body
            .toString('utf8')
            .split('\n')
            .some(line => {
              if (!listing) return /^1:\[/.test(line)
              if (!line.startsWith('1:{')) return false
              const result = JSON.parse(line.slice(2))
              return Array.isArray(result.data) && result.page === 1 && result.data.length <= 50
            }))
      )
        throw new Error('SEARCH_READ_FAILED')
      if (searchBody && !headersToSend['next-action']) {
        if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(headers['content-type'] ?? ''))
          throw new Error('SEARCH_READ_FAILED')
        const payload = JSON.parse(body.toString('utf8'))
        if (!payload || typeof payload !== 'object' || payload.error || payload.errors || payload.success === false)
          throw new Error('SEARCH_READ_FAILED')
      }
      if (
        (scope.allowSearch || listings) &&
        request.resourceType() === 'script' &&
        /^(?:application|text)\/(?:java|ecma)script\b/i.test(headers['content-type'] ?? '')
      )
        indexSearchActions(body, documentActions)
      if (result) {
        if (receivedSearchList) {
          confirmedEmptyUrl = emptyListUrl = undefined
          throw new Error('AMBIGUOUS_SEARCH_RESPONSE')
        }
        receivedSearchList = true
      }
      if (
        result &&
        /^text\/x-component\b/i.test(headers['content-type'] ?? '') &&
        emptySearchResponse(body, result.url)
      ) {
        emptyListUrl = result.url
        confirmedEmptyUrl = result.url
      }
      // A failed suggestion cannot establish absence. Require the actual GET
      // response for the destination to corroborate the displayed empty state.
      if (
        result?.message &&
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
          ...Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith('access-control-'))),
          'content-type': headers['content-type'] ?? 'application/octet-stream',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    } finally {
      await closeClient(client)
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
  /** Nothing was clicked, typed or submitted, so a request belongs to the page itself, such as a visit counter. */
  const idle = () => !interaction && !(watching && Date.now() <= watching.until)
  // Nothing reaches the site. The page sees a quiet connection, as with live reload on a development server.
  await context.routeWebSocket('**/*', socket => {
    socket.onMessage(() => {
      if (!idle()) held = true
    })
  })
  /** Keeps a request from the site while the page stays open. It can leave content out, unless it was only counting. */
  function hold(content: boolean) {
    interrupted = true
    if (content) held = true
    onPartialRender?.(content ? 'held' : 'background')
  }
  function divert(url: URL) {
    if (url.origin === scope.origin && !url.search) redirect ??= url.pathname
    deny('REDIRECT_BLOCKED')
  }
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
  // A person can only judge a request they can read, so its address and data must be short, plain and free of secrets.
  function reviewable(route: Route, url: URL) {
    const request = route.request()
    const headers = request.headers()
    const body = request.postDataBuffer()
    return (
      ['xhr', 'fetch'].includes(request.resourceType()) &&
      request.frame() === page.mainFrame() &&
      !request.redirectedFrom() &&
      url.origin === scope.origin &&
      !url.username &&
      !url.password &&
      !url.hash &&
      /^\/[\w./-]{1,160}$/.test(url.pathname) &&
      url.search.length <= 300 &&
      !secretText.test(url.pathname + url.search) &&
      !headers['next-action'] &&
      !headers.authorization &&
      ['POST', 'PUT', 'PATCH', 'DELETE', 'GET'].includes(request.method()) &&
      (!body?.length ||
        (body.length <= 2048 &&
          reviewableBody.test(headers['content-type'] ?? '') &&
          !secretText.test(body.toString('utf8')) &&
          Buffer.from(body.toString('utf8')).equals(body)))
    )
  }
  // An operation behind a control has no implicit consent. Scenario design records it without sending it.
  // A run sends it once, after a person allows that exact request.
  async function effect(route: Route, active: NonNullable<typeof interaction>) {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    if (Date.now() > active.until || !reviewable(route, url)) return false
    const body = request.postDataBuffer()?.toString('utf8') ?? ''
    const type = request.headers()['content-type'] ?? ''
    const path = url.pathname + url.search
    const stop = async (code?: string) => {
      if (code) deny(code)
      await route.abort().catch(() => undefined)
      return true
    }
    const digest = createHash('sha256')
      .update(JSON.stringify([active.control, loaded, method, url.href, type, body]))
      .digest('hex')
    if (!scope.ask) {
      pendingEffect ??= { method, path, digest }
      return stop()
    }
    // A page that repeats a request, or keeps sending new ones, is not what the person agreed to.
    if (asking || asked.has(digest) || asked.size >= 3) return stop('UNAPPROVED_REQUEST')
    asked.add(digest)
    asking = scope.ask({ method, url: url.href, body })
    let answer: PermissionAnswer
    try {
      answer = await asking
    } finally {
      asking = undefined
    }
    if (answer !== 'ALLOWED') return stop(answer === 'REFUSED' ? 'PERMISSION_REFUSED' : 'PERMISSION_EXPIRED')
    // The page can give up while it waits. Sending the request then would change data without a visible result.
    if (blocked || page.isClosed() || request.failure()) return stop('PERMISSION_TOO_LATE')
    active.until = Date.now() + 15_000
    active.changed = true
    delete active.replayUrl
    const client = await openClient()
    try {
      effectUncertain = true
      const response = await client.fetch(url.href, {
        method,
        headers: { origin: scope.origin, ...(body && { 'content-type': type }) },
        ...(body && { data: body }),
        maxRedirects: 0,
        maxRetries: 0,
        timeout: 10_000,
      })
      const content = await response.body()
      effectUncertain = false
      if (response.url() !== url.href || (response.status() >= 300 && response.status() < 400))
        return stop('REDIRECT_BLOCKED')
      // A refusal by the site is a result too. The page shows it and the test checks what appears.
      await route.fulfill({
        status: response.status(),
        body: content,
        headers: { 'content-type': response.headers()['content-type'] ?? 'application/octet-stream' },
      })
    } finally {
      await closeClient(client)
    }
    return true
  }
  async function sendSearch(route: Route, headers: Record<string, string>, body: string) {
    sentSearch = true
    const read = resource(route, { ...headers, origin: scope.origin }, undefined, body).catch(async () => {
      deny('RESOURCE_UNAVAILABLE')
      await route.abort().catch(() => undefined)
    })
    resources.add(read)
    try {
      await read
    } finally {
      resources.delete(read)
    }
  }
  async function handle(route: Route) {
    const request = route.request()
    // Embedded frames and visit beacons never carry the page's own content. Leave them out and keep the page.
    if (request.frame() !== page.mainFrame() || request.resourceType() === 'ping') {
      onPartialRender?.('background')
      await route.abort('blockedbyclient')
      return
    }
    if (
      !blocked &&
      loaded &&
      scope.loadResources &&
      !interaction?.sensitive &&
      request.method() === 'POST' &&
      ['fetch', 'xhr'].includes(request.resourceType()) &&
      !request.redirectedFrom() &&
      remaining > 0
    ) {
      const id = request.headers()['next-action']
      if (
        listings &&
        !listed &&
        !watching &&
        !interaction &&
        request.resourceType() === 'fetch' &&
        actions.get(id) === 'listing' &&
        request.url() === loaded &&
        page.url() === loaded &&
        scope.routes.some(path => publicReadPath(path) && loaded === scope.origin + path) &&
        /^text\/plain(?:;\s*charset=utf-8)?$/i.test(request.headers()['content-type'] ?? '')
      ) {
        const payload = listingBody(request.postDataBuffer())
        if (payload) {
          listed = true
          remaining--
          const read = resource(
            route,
            {
              'next-action': id,
              'content-type': 'text/plain;charset=UTF-8',
              accept: 'text/x-component',
              origin: scope.origin,
            },
            undefined,
            payload,
            false,
            true,
          ).catch(async () => {
            interrupted = held = true
            onPartialRender?.('data')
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
      const body = graphqlRead({
        url: request.url(),
        contentType: request.headers()['content-type'] ?? '',
        body: request.postDataBuffer(),
      })
      if (body) {
        remaining--
        const read = resource(
          route,
          { 'content-type': 'application/json', accept: 'application/json', origin: scope.origin },
          undefined,
          body,
        ).catch(async () => {
          held = interrupted = true
          if (onPartialRender) onPartialRender('data')
          else if (!idle()) deny('RESOURCE_UNAVAILABLE')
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
      !blocked &&
      !sentSearch &&
      scope.allowSearch &&
      scope.loadResources &&
      watching?.query &&
      watching.field &&
      Date.now() <= watching.until &&
      loaded === watching.url &&
      page.url() === loaded &&
      publicTerm(watching.query) &&
      request.method() === 'POST' &&
      ['fetch', 'xhr'].includes(request.resourceType()) &&
      request.frame() === page.mainFrame() &&
      !request.redirectedFrom() &&
      !request.headers()['next-action']
    ) {
      const url = new URL(request.url())
      if (
        url.href === scope.origin + url.pathname &&
        publicReadPath(url.pathname) &&
        searchEndpoint.test(url.pathname)
      ) {
        const payload = searchPayload(request.headers()['content-type'] ?? '', request.postDataBuffer(), watching.query)
        if (payload) {
          return sendSearch(route, { 'content-type': payload.mime, accept: 'application/json' }, payload.body)
        }
      }
    }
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
        const actionId = request.headers()['next-action']
        const url = new URL(request.url())
        const query = watching?.query
        if (
          first &&
          !sentSearch &&
          page.url() === loaded &&
          watching?.field &&
          query &&
          publicTerm(query) &&
          scope.loadResources &&
          url.origin === scope.origin &&
          !url.search &&
          !url.hash &&
          !url.username &&
          !url.password &&
          (scope.routes.includes(url.pathname) || url.href === followUpUrl) &&
          actions.get(actionId) === 'search' &&
          request.postDataBuffer()?.equals(Buffer.from(JSON.stringify([query])))
        ) {
          return sendSearch(
            route,
            {
              'next-action': actionId,
              'content-type': 'text/plain;charset=UTF-8',
              accept: 'text/x-component',
            },
            JSON.stringify([query]),
          )
        }
        suppressed = true
        await route.abort('blockedbyclient')
        return
      }
    }
    if (
      !blocked &&
      loaded &&
      interaction?.control &&
      (request.method() !== 'GET' || new URL(request.url()).origin === scope.origin) &&
      (request.method() !== 'GET' ||
        !readablePath(new URL(request.url()).pathname) ||
        (interaction.sensitive && !interaction.changed && ['xhr', 'fetch'].includes(request.resourceType())))
    ) {
      let handled = false
      const work = effect(route, interaction)
        .then(value => {
          handled = value
        })
        .catch(async () => {
          deny('REQUEST_UNCERTAIN')
          await route.abort().catch(() => undefined)
        })
      resources.add(work)
      try {
        await work
      } finally {
        resources.delete(work)
      }
      if (handled || blocked) return
    }
    // A write that the page starts on its own is never sent. The rest of the page stays usable.
    if (
      scope.loadResources &&
      loaded &&
      !blocked &&
      idle() &&
      (request.method() !== 'GET' ? request.resourceType() !== 'document' : request.resourceType() === 'eventsource')
    ) {
      const url = new URL(request.url())
      hold(url.origin === scope.origin && !telemetry.test(url.pathname))
      await route.abort('blockedbyclient')
      return
    }
    if (scope.loadResources && loaded && !blocked && resourceKinds.has(request.resourceType())) {
      const url = new URL(request.url())
      if (
        ['GET', 'HEAD'].includes(request.method()) &&
        !request.redirectedFrom() &&
        request.frame() === page.mainFrame() &&
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password
      ) {
        // Sites load scripts, styles, fonts and data from other addresses, as in any browser. Only reads are sent.
        const outside = url.origin !== scope.origin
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
          /^\/[\w./%()@~+-]+\.(?:m?js|[jt]sx?|css|vue|svelte)$/.test(url.pathname) &&
          !/%2f|%5c/i.test(url.pathname)
        const data = kind === 'fetch' || kind === 'xhr'
        const opening = data && !flight && idle()
        const readable = outside
          ? !flight && (opening || !data || !interaction?.sensitive) && (!data || backgroundRead(url))
          : (opening && backgroundRead(url)) ||
            bundle ||
            ((readablePath(url.pathname, true) || (flight && !!interaction)) && publicParameters(url, true))
        if (!readable) {
          if (opening) {
            hold(!outside && !telemetry.test(url.pathname))
          } else if (required && !onPartialRender) deny('UNAPPROVED_REQUEST')
          else onPartialRender?.(kind)
          await route.abort('blockedbyclient')
          return
        }
        let outgoing: Record<string, string> = { accept: '*/*' }
        if (flight && interaction) {
          url.searchParams.delete('_rsc')
          // Layouts and sibling components can read independently of the results route.
          // Only a matching transition can set the destination or confirm an assertion.
          const navigates = authorized(url)
          if (
            !navigates &&
            (!publicReadPath(url.pathname) ||
              searchSegment(url.pathname) ||
              [...url.searchParams.keys()].some(key => searchKey.test(key)))
          ) {
            deny('UNAPPROVED_REQUEST')
            await route.abort('blockedbyclient')
            return
          }
          if (navigates) interaction.flight = url.pathname + '?' + url.searchParams.toString()
          outgoing = flightHeaders(headers, interaction.route)
          if (navigates && watching && interaction.query && loaded === watching.url && carriesQuery(url, interaction)) {
            watching.resultUrl = url.href
            if (suggestion) suggestion.to = url.href
          }
        }
        if (outside) outgoing.origin = scope.origin
        if (remaining <= 0 || resources.size >= 400) {
          if (required) deny('RESOURCE_LIMIT')
          else onPartialRender?.(kind)
          await route.abort('blockedbyclient')
          return
        }
        remaining--
        const result =
          flight &&
          authorized(url) &&
          interaction?.keyboardSearch &&
          interaction.query &&
          url.href !== loaded &&
          carriesQuery(url, interaction)
            ? { url: url.href, message: interaction.emptyMessage }
            : undefined
        const read = resource(route, outgoing, result, undefined, opening).catch(async () => {
          // A tracker or advert that fails says nothing about this site.
          if (outside && required && (idle() || !data)) hold(false)
          else if (onPartialRender) onPartialRender(data ? 'data' : kind)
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
      onPartialRender &&
      !blocked &&
      request.method() === 'GET' &&
      request.resourceType() === 'document' &&
      loaded &&
      !expected
    ) {
      // The page sends its visitors elsewhere. Exploration can then open that page itself.
      divert(new URL(request.url()))
      await route.abort()
      return
    }
    if (
      blocked ||
      request.method() !== 'GET' ||
      request.resourceType() !== 'document' ||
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
    listed = false
    actions = new Map()
    pending = dispatch(route, fresh)
    await pending
  }
  async function dispatch(route: Route, fresh: boolean) {
    const request = route.request()
    // Only a project-approved passive exploration can supply a scoped document reader.
    // An isolated, one-request cookie jar also prevents a target's Set-Cookie response or page script
    // from granting access to a subsequent design observation.
    let signedResponse: import('playwright').APIResponse | undefined
    const client = await openClient()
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
        const moved = response.status() >= 300 && response.status() < 400
        const destination = moved && headers.location ? URL.parse(headers.location, scope.origin) : null
        const signIn = readOnlyLoginChallenge(response.status(), destination?.pathname)
        if (moved && destination && !signIn) divert(destination)
        deny(onPartialRender && signIn ? 'SIGN_IN_REQUIRED' : moved ? 'REDIRECT_BLOCKED' : 'DOCUMENT_UNAVAILABLE')
        await route.abort()
        return
      }
      // Intersect with the site's policy. Route interception independently enforces origin and method.
      const policy = scope.loadResources
        ? "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' http: https:; style-src 'self' 'unsafe-inline' http: https:; img-src 'self' data: blob: http: https:; font-src 'self' data: http: https:; media-src 'self' blob: http: https:; connect-src 'self' http: https: ws: wss:; form-action 'self'; base-uri 'self'; frame-src 'none'; worker-src 'none'"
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
      await closeClient(client)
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
    // An embedded frame has no way to load anything, so it only ever shows an empty box.
    if (frame !== page.mainFrame() || frame.url() === loaded) return
    if (onPartialRender && loaded && !blocked && idle()) {
      const url = URL.parse(frame.url())
      if (!url || url.origin !== scope.origin) return deny('UNEXPECTED_NAVIGATION')
      // A page can write its filters into its own address. Another path is a redirect.
      if (url.pathname !== new URL(loaded).pathname) return divert(url)
      loaded = frame.url()
      return
    }
    if (!authorized(new URL(frame.url()))) return deny('UNEXPECTED_NAVIGATION')
    loaded = frame.url()
    interaction = undefined
  })
  page.on('pageerror', () => {
    // A held request never answers, so the page may report its own failure.
    if (pendingEffect || (interrupted && !onPartialRender)) return
    if (onPartialRender) onPartialRender('render')
    else deny('PARTIAL_RENDER')
  })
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
    // Start a new result check only after replay has verified the prior
    // destination and its visible outcome. The second query may send one
    // search request on that exact page under the same action and origin checks.
    beginFollowUp(destination: string) {
      const url = currentPage()
      if (followUpUrl || url !== new URL(destination, scope.origin).href) throw new Error('OBSERVER_SCOPE')
      followUpUrl = url
      sentSearch = false
      watching = suggestion = undefined
      confirmedEmptyUrl = emptyListUrl = undefined
      receivedSearchList = suppressed = false
    },
    watchInput(query?: string, field?: string) {
      watching = { url: currentPage(), until: Date.now() + 5000, query, field }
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
      // A native search form may intercept submit and fetch the results instead.
      if (!query || watching?.query !== query.value) watching = undefined
      suggestion = undefined
      confirmedEmptyUrl = undefined
      emptyListUrl = undefined
      receivedSearchList = false
      sentSearch = false
      followUpUrl = undefined
      expected = url.href
      return expected
    },
    async settle() {
      // Permit the browser to enqueue native form/link navigation. Once disarmed no late request can
      // reach the site, including a timer-based navigation from a same-document interaction.
      if (expected !== null && !blocked) await new Promise(resolve => setTimeout(resolve, 180))
      let until = Date.now() + 700
      while (
        interaction &&
        !blocked &&
        (asking || (Date.now() < interaction.until && (resources.size || Date.now() < until)))
      ) {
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
      // A page that opens after a change can be delivered just before the browser commits it.
      while (!blocked && !page.isClosed() && loaded && page.url() !== loaded && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 25))
      if (uncertain || effectUncertain) throw new Error('OBSERVER_EFFECT_UNCERTAIN')
    },
    disarm() {
      expected = null
      interaction = undefined
      watching = undefined
    },
    get emptySearchList() {
      return !!emptyListUrl && emptyListUrl === loaded && loaded === page.url() && !blocked
    },
    get confirmedEmpty() {
      return !!confirmedEmptyUrl && confirmedEmptyUrl === loaded && loaded === page.url() && !blocked
    },
    /** The same-site path that this page sends its visitors to. */
    get redirect() {
      return redirect
    },
    /** The page asked for content that was not sent, so an absence proves nothing. */
    get held() {
      return held
    },
    get pendingEffect() {
      return pendingEffect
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
  return !['image', 'font', 'media', 'background', 'held'].includes(reason)
}

export function readOnlyLoginChallenge(status: number, path?: string) {
  return (
    status === 401 ||
    (status >= 300 && status < 400 && !!path && /\/(?:sign[-_]?in|log[-_]?in|authenticate|sso)(?:\/|$)/i.test(path))
  )
}
