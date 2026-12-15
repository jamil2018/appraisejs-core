import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright'
import { z } from 'zod'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import {
  observerProbeSchema,
  observerScopeSchema,
  type ObserverCheck,
  type ObserverEvent,
  type ObserverHooks,
  type ObserverNode,
  type ObserverObservation,
  type ObserverProbe,
  type ObserverScope,
} from './journey-observer-contract'
import { observerDocument, resultItems, type Sample } from './journey-observer-document'
import { guardObserverPage } from './journey-observer-runtime'
export type * from './journey-observer-contract'

type Capture = { sample: Sample; observation: ObserverObservation }
type Region = ObserverNode['region']
type Read = (sample: Sample) => boolean
type Guard = Awaited<ReturnType<typeof guardObserverPage>>
type DocumentReader = Awaited<ReturnType<typeof observerDocument>>
type Transition = { action: 'fill' | 'submit' | 'open'; before: Capture; targetRef: string; query?: string }

function eligible(sample: Sample, region: Region, role: string) {
  return sample.tree.filter(node => node.region === region && node.role === role)
}
function signalNodes(sample: Sample, probe: ObserverProbe, terminal = false) {
  const region = probe.kind === 'inspect' ? probe.region : undefined
  const roles =
    probe.kind === 'detail'
      ? terminal
        ? ['heading']
        : ['link']
      : probe.kind === 'inspect'
        ? ['button', 'link', 'heading', 'status', 'text']
        : ['heading', 'status', 'text', 'link', 'item']
  return sample.tree.filter(
    node =>
      (!region || node.region === region) &&
      (probe.kind === 'inspect' || node.region === 'main') &&
      roles.includes(node.role) &&
      !!probe.expected &&
      node.name === probe.expected,
  )
}

function failureReason(sample: Sample) {
  return sample.access ? 'SIGN_IN_REQUIRED' : !sample.complete ? 'INCOMPLETE_STATE' : null
}
function publicLiteral(text: string) {
  return /^[\p{L}\p{N} .,!?_'’()–-]{1,120}$/u.test(text) && !/\d{6}|[\w-]{32}|password|secret|bearer|token/i.test(text)
}

// The cache lives for one owned document session, never across a Journey or scope change. Even a hit
// rechecks the current loader, unique element identities, names, visibility, disabled state and form targets.
function captureState(doc: DocumentReader, guard: Guard, page: Page, scope: ObserverScope, hooks: ObserverHooks) {
  let current: Capture | undefined
  let pending: Promise<Capture | null> | undefined
  let generation = 0
  let dirty = false
  async function read(ready: Read, change?: Transition) {
    const until = Date.now() + 1800
    let sample: Sample | undefined
    let previous = ''
    let stableSince = 0
    while (!guard.blocked) {
      if (guard.ready) {
        sample = await doc.read().catch(() => undefined)
        if (sample && guard.ready) {
          const fingerprint = hashCanonical(sample)
          if (
            !dirty &&
            current &&
            current.observation.complete &&
            fingerprint === hashCanonical(current.sample) &&
            Date.now() - Date.parse(current.observation.capturedAt) < 10000 &&
            ready(sample)
          ) {
            await hooks.cache?.('HIT')
            return current
          }
          if (previous !== fingerprint) {
            previous = fingerprint
            stableSince = Date.now()
          }
          if (Date.now() - stableSince >= 220 && sample.complete && (sample.access || ready(sample))) break
        }
      }
      if (Date.now() >= until) {
        if (!sample || !guard.ready) return null
        if (Date.now() - stableSince < 220) sample.complete = false
        break
      }
      await delay(80)
    }
    if (!sample || !guard.ready) return null
    await hooks.cache?.(current ? 'STALE' : 'MISS')
    const { tree, complete, access, matches } = sample
    const route = new URL(page.url()).pathname
    const transition = change && {
      action: change.action,
      beforeId: change.before.observation.id,
      targetRef: change.targetRef,
      documentChanged: sample.documentId !== change.before.sample.documentId,
      ...(change.action === 'fill'
        ? {
            inputAccepted:
              sample.documentId === change.before.sample.documentId &&
              (await doc
                .perform(sample, { kind: 'matches', ref: change.targetRef, query: change.query })
                .catch(() => false)),
          }
        : {}),
    }
    if (!guard.ready) return null
    const body = {
      ...(transition ? { transition } : {}),
      id: 'job_' + randomUUID(),
      route,
      generation: ++generation,
      capturedAt: new Date().toISOString(),
      complete: complete && !access,
      signature: hashCanonical({ route, tree, complete, access, matches, emptySignals: sample.emptySignals }),
      tree,
    }
    const observation = { ...body, digest: hashCanonical({ scope, body, version: 1 }) }
    await hooks.observe(observation)
    dirty = false
    current = { sample, observation }
    return current
  }
  return {
    invalidate() {
      dirty = true
    },
    async inspect(ready: Read, change?: Transition) {
      if (pending) {
        const shared = pending
        await hooks.cache?.('SHARED')
        return shared
      }
      pending = read(ready, change)
      try {
        return await pending
      } finally {
        pending = undefined
      }
    },
  }
}

type Session = {
  scope: ObserverScope
  doc: DocumentReader
  guard: Guard
  state: ReturnType<typeof captureState>
  act: (probeId: string, action: ObserverEvent['action'], run: () => Promise<boolean>) => Promise<boolean>
}

async function verify(
  probe: ObserverProbe,
  initial: Capture | null,
  { scope, doc, guard, state, act }: Session,
): Promise<ObserverCheck> {
  const { kind, query = '', region = 'main', id } = probe
  const result: ObserverCheck = {
    probeId: id,
    status: 'UNRESOLVED',
    reason: 'NO_OBSERVATION',
    subject: kind === 'inspect' ? 'Visible control' : region === 'header' ? 'Header search' : 'Page search',
    signal: 'No reliable observation',
    observationIds: [],
    beforeId: null,
    afterId: null,
    bindings: {},
    targetRef: null,
    signalRef: null,
  }
  function end(reason: string, status: ObserverCheck['status'] = 'UNRESOLVED', signal?: string) {
    result.status = status
    result.reason = reason
    if (signal) result.signal = signal
    return result
  }
  function record(capture: Capture | null) {
    if (!capture) return guard.blocked ?? 'CAPTURE_UNAVAILABLE'
    const { observation, sample } = capture
    result.observationIds.push(observation.id)
    result.beforeId ??= observation.id
    result.afterId = observation.id
    return failureReason(sample)
  }
  if (
    !scope.routes.includes(probe.route) ||
    (kind === 'detail' && (!probe.detailRoute || !scope.routes.includes(probe.detailRoute)))
  )
    return end('ROUTE_NOT_APPROVED', 'PERMISSION')
  if (kind !== 'inspect' && !scope.allowSearch) return end('SEARCH_NOT_APPROVED', 'PERMISSION')
  if (
    (kind !== 'fill' && !publicLiteral(probe.expected ?? '')) ||
    (!['inspect', 'blank'].includes(kind) && !publicLiteral(query)) ||
    (kind === 'blank' && query)
  )
    return end('PUBLIC_EXAMPLE_REQUIRED')
  const issue = record(initial)
  if (!initial || issue) return end(issue ?? 'CAPTURE_UNAVAILABLE')
  if (kind === 'inspect') {
    const nodes = signalNodes(initial.sample, probe)
    if (nodes.length !== 1) return end(nodes.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND')
    const target = nodes[0]
    if (!target.enabled || !target.locator) return end('TARGET_NOT_ACTIONABLE')
    result.targetRef = result.signalRef = target.ref
    result.bindings.result = target.locator
    return end('UNIQUE_VISIBLE_TARGET', 'VERIFIED', target.name)
  }
  const fields = eligible(initial.sample, region, 'searchbox')
  if (fields.length !== 1) {
    const other = eligible(initial.sample, region === 'main' ? 'header' : 'main', 'searchbox')
    if (!fields.length && other.length === 1)
      return end(
        'REGION_MISMATCH',
        'MISMATCH',
        other[0].region === 'header' ? 'A header search field is visible' : 'A page search field is visible',
      )
    return end(fields.length ? 'AMBIGUOUS_FIELD' : 'FIELD_NOT_FOUND')
  }
  const field = fields[0]
  if (!field.enabled || !field.locator) return end('FIELD_NOT_ACTIONABLE')
  result.targetRef = field.ref
  result.bindings.field = field.locator
  const form = initial.sample.fields.find(item => item.ref === field.ref)
  if (kind !== 'fill' && !form) return end('UNAPPROVED_SUBMISSION', 'PERMISSION')
  if (!(await act(id, 'fill', () => doc.perform(initial.sample, { kind: 'fill', ref: field.ref, query }))))
    return end(guard.blocked ?? 'STALE_FIELD')
  const filled = await state.inspect(sample => eligible(sample, region, 'searchbox').length > 0, {
    action: 'fill',
    before: initial,
    targetRef: field.ref,
    query,
  })
  const fillIssue = record(filled)
  if (!filled || fillIssue) return end(fillIssue ?? 'CAPTURE_UNAVAILABLE')
  if (!filled.observation.transition?.inputAccepted) return end('FIELD_VALUE_UNCONFIRMED')
  if (kind === 'fill') {
    result.signalRef = field.ref
    return end('VALUE_ACCEPTED', 'VERIFIED', 'The visible search field accepted the probe')
  }
  if (!form) return end('UNAPPROVED_SUBMISSION', 'PERMISSION')
  if (form.submit) {
    const submit = filled.sample.tree.find(node => node.ref === form.submit)
    if (!submit?.enabled || !submit.locator) return end('SUBMIT_NOT_ACTIONABLE')
    result.bindings.submit = submit.locator
  }
  const submitted = await act(id, 'submit', async () => {
    guard.allow(probe.route, form.name ? { name: form.name, value: query } : undefined)
    return doc.perform(filled.sample, { kind: 'submit', ...form, query })
  })
  if (!submitted) return end(guard.blocked ?? 'STALE_SUBMISSION')
  const response = await state.inspect(sample => signalNodes(sample, probe).length > 0, {
    action: 'submit',
    before: filled,
    targetRef: form.submit ?? field.ref,
  })
  guard.disarm()
  const responseIssue = record(response)
  if (!response || responseIssue) return end(responseIssue ?? 'CAPTURE_UNAVAILABLE')
  const signals = signalNodes(response.sample, probe)
  if (signals.length !== 1) return end(signals.length ? 'AMBIGUOUS_SIGNAL' : 'SIGNAL_NOT_FOUND')
  if (response.sample.documentId === filled.sample.documentId && signalNodes(filled.sample, probe).length)
    return end('TRANSITION_UNCONFIRMED')
  let signal = signals[0]
  if (!signal.enabled || !signal.locator) return end('SIGNAL_NOT_ACTIONABLE')
  if (kind === 'empty') {
    if (response.sample.matches) return end('UNRELATED_MATCHES', 'MISMATCH', 'Result items remain visible')
    if (response.sample.hiddenMatches) return end('HIDDEN_RESULT_ITEMS')
    if (!response.sample.emptySignals.includes(signal.ref)) return end('AMBIGUOUS_RESULT_REGION')
    result.bindings.emptyResults = resultItems
  }
  if (kind === 'blank') {
    const usable = eligible(response.sample, region, 'searchbox')
    if (usable.length !== 1 || !usable[0].enabled || !usable[0].locator) return end('FIELD_NO_LONGER_USABLE')
    result.bindings.usable = usable[0].locator
  }
  if (kind === 'detail') {
    const detailRoute = probe.detailRoute!
    if (!response.sample.links.some(link => link.ref === signal.ref && link.route === detailRoute))
      return end('DETAIL_TARGET_MISMATCH', 'MISMATCH', 'The matching link does not point to the approved detail page')
    result.bindings.link = signal.locator
    if (
      !(await act(id, 'open', async () => {
        guard.allow(detailRoute)
        return doc.perform(response.sample, { kind: 'open', ref: signal.ref, route: detailRoute })
      }))
    )
      return end(guard.blocked ?? 'STALE_LINK')
    const detail = await state.inspect(
      sample => sample.documentId !== response.sample.documentId && signalNodes(sample, probe, true).length > 0,
      { action: 'open', before: response, targetRef: signal.ref },
    )
    guard.disarm()
    const detailIssue = record(detail)
    if (!detail || detailIssue) return end(detailIssue ?? 'CAPTURE_UNAVAILABLE')
    const headings = signalNodes(detail.sample, probe, true)
    if (
      detail.observation.route !== detailRoute ||
      detail.sample.documentId === response.sample.documentId ||
      headings.length !== 1
    )
      return end('DETAIL_UNCONFIRMED')
    signal = headings[0]
  }
  if (!signal.locator) return end('LOCATOR_UNAVAILABLE')
  result.signalRef = signal.ref
  result.bindings.result = signal.locator
  return end('TRANSITION_OBSERVED', 'VERIFIED', signal.name)
}

/** Bounded design-time probes only. No model-supplied code, selectors, cookie access or test pass authority. */
export async function observeJourney(
  page: Page,
  input: ObserverScope,
  plan: ObserverProbe[],
  hooks: ObserverHooks,
): Promise<ObserverCheck[]> {
  const scope = observerScopeSchema.parse(input)
  const probes = z.array(observerProbeSchema).min(1).max(32).parse(plan)
  if (new Set(probes.map(p => p.id)).size !== probes.length) throw new Error('OBSERVER_DUPLICATE_PROBE')
  const guard = await guardObserverPage(page, scope)
  const cdp = await page.context().newCDPSession(page)
  const approved = probes.flatMap(p => (p.expected && publicLiteral(p.expected) ? [p.expected] : []))
  const doc = await observerDocument(cdp, approved, scope.routes)
  const state = captureState(doc, guard, page, scope, hooks)
  let step = 0
  let reset = false
  const act: Session['act'] = async (probeId, action, run) => {
    if (guard.blocked) return false
    const event = { probeId, action, step: ++step }
    await hooks.before(event)
    state.invalidate()
    let done = false
    try {
      done = !guard.blocked && (await run())
    } catch {
      // Never replay a possibly dispatched interaction. Keep the caller's reservation open for reconciliation.
      if (action !== 'navigate' || !guard.blocked) throw new Error('OBSERVER_EFFECT_UNCERTAIN')
    }
    await guard.settle()
    if (!done) guard.disarm()
    if (done && action !== 'fill') reset = action !== 'navigate'
    await hooks.after(event)
    return done && !guard.blocked
  }
  const checks: ObserverCheck[] = []
  try {
    for (let index = 0; index < probes.length;) {
      const probe = probes[index++]
      const group = [probe]
      while (probe.kind === 'inspect' && probes[index]?.kind === 'inspect' && probes[index].route === probe.route)
        group.push(probes[index++])
      const allowed =
        scope.routes.includes(probe.route) &&
        (probe.kind === 'inspect' || scope.allowSearch) &&
        (probe.kind !== 'detail' || scope.routes.includes(probe.detailRoute ?? ''))
      if (allowed && (reset || page.url() !== scope.origin + probe.route)) {
        await act(probe.id, 'navigate', async () => {
          await page.goto(guard.allow(probe.route), { waitUntil: 'load', timeout: 7000 })
          return !guard.blocked
        })
      }
      const ready: Read = sample =>
        group.every(p =>
          p.kind === 'inspect'
            ? signalNodes(sample, p).length
            : eligible(sample, p.region ?? 'main', 'searchbox').length,
        )
      const initial = allowed && !guard.blocked ? await Promise.all(group.map(() => state.inspect(ready))) : []
      for (const [offset, item] of group.entries()) {
        const check = await verify(item, initial[offset] ?? null, { scope, doc, guard, state, act })
        await hooks.check(check)
        checks.push(check)
      }
    }
    return checks
  } finally {
    guard.disarm()
    await cdp.detach().catch(() => undefined)
  }
}

// The analyst has no action interface. Only project safe semantic facts and visible navigation
// links that match a public candidate. Never give the model selectors, DOM text or response bodies.
export async function inspectAnalysisPage(
  page: Page,
  input: ObserverScope,
  path: string,
  labels: string[],
  mode: 'analysis' | 'design' = 'analysis',
) {
  const scope = observerScopeSchema.parse({ ...input, allowSearch: false, loadResources: true })
  const issues = new Set<string>()
  const guard = await guardObserverPage(page, scope, mode === 'design' ? reason => issues.add(reason) : undefined)
  const cdp = await page.context().newCDPSession(page)
  try {
    const doc = await observerDocument(cdp, labels.filter(publicLiteral), scope.routes)
    const state = captureState(doc, guard, page, scope, { before() {}, after() {}, observe() {}, check() {} })
    try {
      await page.goto(guard.allow(path), { waitUntil: 'load', timeout: mode === 'design' ? 20000 : 10000 })
    } catch {
      if (!guard.blocked) throw new Error('OBSERVER_EFFECT_UNCERTAIN')
    }
    await guard.settle()
    if (guard.blocked) {
      if (mode === 'design') throw new Error(guard.blocked)
      return
    }
    const capture = await state.inspect(sample => sample.tree.some(node => !['main', 'banner'].includes(node.role)))
    if (!capture || !guard.ready || capture.observation.route !== path) return
    if (capture.sample.access) {
      if (mode === 'design') throw new Error('SIGN_IN_REQUIRED')
      return
    }
    if (!capture.observation.complete) {
      if (mode !== 'design') return
      for (const reason of capture.sample.limitations) issues.add(reason)
      if (!capture.sample.limitations.length) issues.add('unstable')
    }
    const partial = issues.size > 0
    const controls = capture.sample.tree
      .filter(node => !['banner', 'main', 'item', 'text'].includes(node.role))
      .slice(0, 24)
      .map(({ name, role, region, enabled }) => ({ name, role, region, enabled }))
    return {
      controls,
      links: partial ? [] : capture.sample.links.map(link => link.route),
      partial,
      issues: [...issues].sort(),
    }
  } finally {
    guard.disarm()
    await cdp.detach().catch(() => undefined)
  }
}
