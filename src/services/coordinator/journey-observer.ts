import {
  publicControlDestination,
  publicReadPath,
  publicTerm,
} from '../../../packages/cucumber-runtime/src/verified-navigation'
import { seriousControl } from '../../../packages/cucumber-runtime/src/sensitive-actions'
import { visibleExamples } from './journey-public-examples'
import { visibleText } from './journey-page-text'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright'
import { z } from 'zod'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { expectedTextIssue } from '@/lib/quality-journey/designer'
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
import {
  narrowedResults,
  localTarget,
  interactionSignals,
  needsInteractionPermission,
  observerDocument,
  policyLimitedVisibility,
  emptyResultSelector,
  liveSearchSignals,
  publicEmptyPattern,
  type Sample,
} from './journey-observer-document'
import { guardObserverPage, requiredForVisibility } from './journey-observer-runtime'
import { markJourneyElements } from './journey-live-view'
export type * from './journey-observer-contract'

type Capture = { sample: Sample; observation: ObserverObservation }
type Region = ObserverNode['region']
type Read = (sample: Sample) => boolean
type Guard = Awaited<ReturnType<typeof guardObserverPage>>
type DocumentReader = Awaited<ReturnType<typeof observerDocument>>
type Transition = {
  action: 'activate' | 'fill' | 'submit' | 'open'
  before: Capture
  targetRef: string
  query?: string
}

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
        ? probe.targetRole
          ? [probe.targetRole]
          : ['button', 'link', 'heading', 'status', 'text']
        : ['heading', 'status', 'text', 'link', 'item']
  // A name read from styled text identifies a control only together with its role.
  const looseNames = probe.kind === 'inspect' && !!probe.targetRole
  const named = sample.tree.filter(
    node => !!probe.expected && node.name === probe.expected && (!node.loose || looseNames),
  )
  const matches = named.filter(
    node =>
      (!region || node.region === region) &&
      (probe.kind === 'inspect' || node.region === 'main') &&
      roles.includes(node.role),
  )
  if (probe.kind === 'search' && probe.fieldName) {
    // A heading and the enclosing link can supply the same title.
    return matches.filter(node => !matches.some(child => child.parent === node.ref))
  }
  if (probe.kind !== 'inspect' || probe.targetRole) return matches
  // A link and the span that supplies its name are one target. Keep
  // independent same-name controls ambiguous, including sibling links.
  const controls = new Set(matches.filter(n => n.role !== 'text').map(n => n.ref))
  return matches.filter(n => n.role !== 'text' || !n.parent || !controls.has(n.parent))
}

function failureReason(sample: Sample) {
  return sample.access ? 'SIGN_IN_REQUIRED' : !sample.complete ? 'INCOMPLETE_STATE' : null
}
function publicLiteral(text: string) {
  return /^[\p{L}\p{N} .,!?_'’()–-]{1,120}$/u.test(text) && !/\d{6}|[\w-]{32}|password|secret|bearer|token/i.test(text)
}

// The cache lives for one owned document session, never across a Journey or scope change. Even a hit
// rechecks the current loader, unique element identities, names, visibility, disabled state and form targets.
function captureState(
  doc: DocumentReader,
  guard: Guard,
  page: Page,
  scope: ObserverScope,
  hooks: ObserverHooks,
  passive = false,
) {
  let current: Capture | undefined
  let pending: Promise<Capture | null> | undefined
  let generation = 0
  let dirty = false
  async function read(ready: Read, change?: Transition) {
    // Client-rendered search pages may still be loading their initial listing after load.
    const until = Date.now() + (change ? 4000 : scope.allowSearch && scope.loadResources ? 8000 : 1800)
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
        if (Date.now() - stableSince < 220) {
          sample.complete = false
          sample.limitations.push('unstable')
        }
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
      ...(passive && !change && policyLimitedVisibility(sample) && { visibilityOnly: true as const }),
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
  discoverEmpty?: boolean
  scope: ObserverScope
  page: Page
  doc: DocumentReader
  guard: Guard
  state: ReturnType<typeof captureState>
  act: (probeId: string, action: ObserverEvent['action'], run: () => Promise<boolean>) => Promise<boolean>
}

export function unresolvedCheck({ id, kind, region = 'main' }: ObserverProbe, reason: string): ObserverCheck {
  return {
    probeId: id,
    status: 'UNRESOLVED',
    reason,
    subject: kind === 'inspect' ? 'Visible control' : region === 'header' ? 'Header search' : 'Page search',
    signal: 'No reliable observation',
    observationIds: [],
    beforeId: null,
    afterId: null,
    bindings: {},
    targetRef: null,
    signalRef: null,
  }
}

async function verify(
  probe: ObserverProbe,
  initial: Capture | null,
  { scope, page, doc, guard, state, act, discoverEmpty }: Session,
): Promise<ObserverCheck> {
  const { kind, query = '', region = 'main', id } = probe
  const result = unresolvedCheck(probe, 'NO_OBSERVATION')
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
    if (
      capture.observation.transition &&
      (kind === 'activate' || kind === 'type' || kind === 'search' || kind === 'empty')
    ) {
      const url = new URL(page.url())
      if (
        url.pathname !== probe.route ||
        ((result.bindings.mode === 'keyboard' || kind === 'activate' || kind === 'type') && (url.search || url.hash))
      )
        result.bindings.destination = url.pathname + url.search + url.hash
    }
    return failureReason(sample)
  }
  if (
    !scope.routes.includes(probe.route) ||
    (kind === 'detail' && (!probe.detailRoute || !scope.routes.includes(probe.detailRoute)))
  )
    return end('ROUTE_NOT_APPROVED', 'PERMISSION')
  if (scope.allowSearch && (!publicReadPath(probe.route) || (probe.detailRoute && !publicReadPath(probe.detailRoute))))
    return end('PROTECTED_DESTINATION', 'PERMISSION')
  if (query && !publicTerm(query)) return end('PUBLIC_EXAMPLE_REQUIRED')
  if (probe.initialQuery && (!probe.live || !publicTerm(probe.initialQuery) || probe.initialQuery === query))
    return end('PUBLIC_EXAMPLE_REQUIRED')
  if (kind !== 'inspect' && !scope.allowSearch) return end('SEARCH_NOT_APPROVED', 'PERMISSION')
  if (
    (kind !== 'fill' && !discoverEmpty && (!probe.expected || expectedTextIssue(probe.expected))) ||
    (!['inspect', 'blank', 'activate'].includes(kind) && !publicLiteral(query)) ||
    (kind === 'blank' && query)
  )
    return end('PUBLIC_EXAMPLE_REQUIRED')
  const issue = record(initial)
  const visibilityOnly = kind === 'inspect' && initial?.observation.visibilityOnly
  if (!initial || (issue && !visibilityOnly)) return end(issue ?? 'CAPTURE_UNAVAILABLE')
  if (kind === 'inspect') {
    const nodes = signalNodes(initial.sample, probe)
    if (visibilityOnly && (nodes.length !== 1 || !nodes[0].enabled || !nodes[0].locator || nodes[0].role === 'text'))
      return end('INCOMPLETE_STATE')
    if (nodes.length !== 1) return end(nodes.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND')
    const target = nodes[0]
    if (!target.enabled || !target.locator) return end('TARGET_NOT_ACTIONABLE')
    result.targetRef = result.signalRef = target.ref
    result.bindings.result = target.locator
    return end(visibilityOnly ? 'VISIBLE_ON_PARTIAL_PAGE' : 'UNIQUE_VISIBLE_TARGET', 'VERIFIED', target.name)
  }
  if (kind === 'activate' || kind === 'type') {
    const target = localTarget(initial.sample, probe.targetRole, probe.fieldName, region)
    result.subject = probe.fieldName ?? 'Page control'
    if (!target || !probe.fieldName || !target.node.locator) return end('TARGET_NOT_ACTIONABLE')
    if (target.destination && !publicControlDestination(target.destination))
      return end('PROTECTED_DESTINATION', 'PERMISSION')
    const sensitive = needsInteractionPermission(probe.fieldName) || seriousControl(probe.fieldName)
    if (needsInteractionPermission(probe.fieldName) && kind === 'type') {
      if (!probe.interactionApproved) return end('ACTION_PERMISSION_REQUIRED', 'PERMISSION')
      result.bindings.permission = 'approved'
    }
    if (interactionSignals(initial.sample, probe.expected).length) return end('TRANSITION_UNCONFIRMED')
    result.bindings.field = target.node.locator
    result.targetRef = target.node.ref
    const action = kind === 'type' ? 'fill' : 'activate'
    if (
      !(await act(id, action, async () => {
        guard.interact({
          route: probe.route,
          destination: target.destination,
          control: target.node.locator!,
          sensitive,
          discoverNavigation: kind === 'activate',
          ...(kind === 'type' && { query }),
        })
        return doc.perform(initial.sample, { kind: action, ref: target.node.ref, route: target.destination, query })
      }))
    )
      return end(guard.blocked ?? 'STALE_TARGET')
    const changed = await state.inspect(
      s => !!guard.pendingEffect || interactionSignals(s, probe.expected).length > 0,
      {
        action,
        before: initial,
        targetRef: target.node.ref,
        query,
      },
    )
    guard.disarm()
    const issue = record(changed)
    if (!changed || issue) return end(issue ?? 'CAPTURE_UNAVAILABLE')
    if (kind === 'type' && !changed.observation.transition?.inputAccepted) return end('FIELD_VALUE_UNCONFIRMED')
    if (guard.pendingEffect) {
      // The change was held here. The run asks a person before sending it, then checks the approved result.
      result.effect = guard.pendingEffect
      result.bindings.permission = 'ask'
      return end('ASKS_DURING_RUN')
    }
    const signals = interactionSignals(changed.sample, probe.expected)
    if (signals.length !== 1) return end(signals.length ? 'AMBIGUOUS_SIGNAL' : 'SIGNAL_NOT_FOUND')
    const signal = signals[0]
    if (!signal.enabled || !signal.locator) return end('SIGNAL_NOT_ACTIONABLE')
    result.signalRef = signal.ref
    result.bindings.result = signal.locator
    return end('OBSERVED_CHANGE', 'VERIFIED', signal.name)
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
  if (probe.fieldName && field.name !== probe.fieldName) return end('FIELD_NOT_FOUND')
  if (!field.enabled || !field.locator) return end('FIELD_NOT_ACTIONABLE')
  result.targetRef = field.ref
  result.bindings.field = field.locator
  const form = initial.sample.fields.find(item => item.ref === field.ref)
  if (kind !== 'fill' && !form) return end('UNSUPPORTED_FORM', 'PERMISSION')
  if (probe.live) {
    if (
      !['search', 'empty'].includes(kind) ||
      probe.pressEnter ||
      !probe.fieldName ||
      !form ||
      !initial.sample.complete ||
      initial.sample.access
    )
      return end('UNSUPPORTED_FORM', 'PERMISSION')
    result.bindings.mode = 'live'
    const liveSignals = (sample: Sample) => {
      const names = probe.expected
        ? [probe.expected]
        : discoverEmpty
          ? [
              ...new Set(
                sample.tree.map(node => node.name).filter(name => publicLiteral(name) && publicEmptyPattern.test(name)),
              ),
            ]
          : []
      return names.flatMap(name => liveSearchSignals(initial.sample, sample, name, region, kind === 'empty'))
    }
    let previous = initial
    for (const value of probe.initialQuery ? [probe.initialQuery, query] : [query]) {
      if (previous !== initial) {
        if (page.url() !== scope.origin + probe.route) return end('INTERMEDIATE_NAVIGATION')
        guard.beginFollowUp(probe.route)
      }
      const before = previous
      const accepted = await act(id, 'fill', () => {
        guard.watchInput(value, probe.fieldName)
        return doc.perform(before.sample, { kind: 'fill', ref: field.ref, query: value })
      })
      if (!accepted) return end(guard.blocked ?? 'STALE_FIELD')
      const changed = await state.inspect(sample => eligible(sample, region, 'searchbox').length === 1, {
        action: 'fill',
        before,
        targetRef: field.ref,
        query: value,
      })
      const issue = record(changed)
      if (!changed || issue) return end(issue ?? 'CAPTURE_UNAVAILABLE')
      if (!changed.observation.transition?.inputAccepted) return end('FIELD_VALUE_UNCONFIRMED')
      if (page.url() !== scope.origin + probe.route) return end('INTERMEDIATE_NAVIGATION')
      if (changed.sample.documentId !== initial.sample.documentId) return end('DOCUMENT_CHANGED')
      previous = changed
    }
    await delay(350)
    await guard.settle()
    state.invalidate()
    const response = await state.inspect(sample => liveSignals(sample).length === 1)
    guard.disarm()
    const issue = record(response)
    if (!response || issue) return end(issue ?? 'CAPTURE_UNAVAILABLE')
    if (guard.suppressed || guard.blocked || response.sample.documentId !== initial.sample.documentId)
      return end('LIVE_RESPONSE_UNCONFIRMED')
    const signals = liveSignals(response.sample)
    if (!signals.length && kind === 'search' && !guard.held) {
      const emptyNames = new Set(
        response.sample.tree
          .map(node => node.name)
          .filter(name => publicLiteral(name) && publicEmptyPattern.test(name)),
      )
      const empty = [...emptyNames].flatMap(name =>
        liveSearchSignals(initial.sample, response.sample, name, region, true),
      )
      if (empty.length === 1) return end('SIGNAL_NOT_FOUND', 'UNRESOLVED', 'Live search showed an empty result state.')
    }
    if (signals.length !== 1) return end(signals.length ? 'AMBIGUOUS_SIGNAL' : 'SIGNAL_NOT_FOUND')
    const signal = signals[0]
    if (!signal.enabled || !signal.locator) return end('SIGNAL_NOT_ACTIONABLE')
    if (kind === 'empty') {
      if (guard.held) return end('OPAQUE_REQUEST_BLOCKED')
      result.bindings.emptyResults = emptyResultSelector(result.bindings)
    }
    result.signalRef = signal.ref
    result.bindings.result = signal.locator
    if (discoverEmpty) return end('EMPTY_STATE_DISCOVERED', 'UNRESOLVED', signal.name)
    return end('LIVE_RESULT_OBSERVED', 'VERIFIED', signal.name)
  }
  if (form?.keyboard && kind !== 'fill') {
    if (!probe.fieldName || !query || !['search', 'empty'].includes(kind) || !publicReadPath(probe.route))
      return end('UNSUPPORTED_FORM', 'PERMISSION')
    result.bindings.mode = 'keyboard'
  }
  if (form?.actionPath && !publicReadPath(form.actionPath)) return end('PROTECTED_DESTINATION', 'PERMISSION')
  if (
    !(await act(id, 'fill', () => {
      if (result.bindings.mode === 'keyboard') guard.watchInput(query, probe.fieldName)
      return doc.perform(initial.sample, { kind: 'fill', ref: field.ref, query })
    }))
  )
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
  if (!form) return end('UNSUPPORTED_FORM', 'PERMISSION')
  if (form.submit && !probe.pressEnter) {
    const submit = filled.sample.tree.find(node => node.ref === form.submit)
    if (!submit?.enabled || !submit.locator) return end('SUBMIT_NOT_ACTIONABLE')
    result.bindings.submit = submit.locator
  }
  const submitted = await act(id, 'submit', async () => {
    if (form.keyboard) {
      if (!(await doc.perform(filled.sample, { kind: 'keyboard', ref: field.ref, query }))) return false
      guard.interact({
        route: probe.route,
        query,
        keyboardSearch: true,
        emptyMessage: kind === 'empty' ? probe.expected : undefined,
      })
      await page.keyboard.press('Enter')
      return true
    }
    if ((kind === 'search' || kind === 'empty') && query && probe.fieldName) guard.watchInput(query, probe.fieldName)
    if (form.actionPath) guard.interact({ route: probe.route, query, destination: form.actionPath })
    else guard.allow(probe.route, form.name ? { name: form.name, value: query } : undefined)
    return doc.perform(filled.sample, { kind: 'submit', ...form, query, pressEnter: probe.pressEnter })
  })
  if (!submitted) return end(guard.blocked ?? 'STALE_SUBMISSION')
  const wasVisible = signalNodes(filled.sample, probe).length > 0
  const filtered = (sample: Sample) =>
    kind === 'search' && !!probe.fieldName && !!probe.expected && narrowedResults(filled.sample, sample, probe.expected)
  const response = await state.inspect(
    sample =>
      discoverEmpty
        ? !!sample.emptyVariant
        : signalNodes(sample, probe).length > 0 && (!wasVisible || kind !== 'search' || filtered(sample)),
    {
      action: 'submit',
      before: filled,
      targetRef: probe.pressEnter ? field.ref : (form.submit ?? field.ref),
    },
  )
  guard.disarm()
  const responseIssue = record(response)
  if (!response || responseIssue) return end(responseIssue ?? 'CAPTURE_UNAVAILABLE')
  if (discoverEmpty) {
    const candidate = response.sample.emptyVariant
    if (
      !candidate ||
      !publicLiteral(candidate) ||
      initial.sample.tree.some(n => n.name === candidate) ||
      filled.sample.tree.some(n => n.name === candidate)
    )
      return end('EMPTY_STATE_UNCONFIRMED')
    probe = { ...probe, expected: candidate }
  }
  if (guard.suppressed && ((kind === 'empty' && !guard.confirmedEmpty) || !result.bindings.destination)) {
    const observed = kind === 'empty' && result.bindings.destination && response.sample.emptyVariant
    return end(
      'OPAQUE_REQUEST_BLOCKED',
      'UNRESOLVED',
      observed
        ? 'Saw “' +
            observed +
            '” on the page. The approved message is “' +
            probe.expected +
            '”. The results response could not confirm it.'
        : undefined,
    )
  }
  if (
    kind === 'empty' &&
    result.bindings.destination &&
    response.sample.emptyVariant &&
    response.sample.emptyVariant !== probe.expected &&
    !signalNodes(response.sample, probe).length
  )
    return end(
      'EMPTY_MESSAGE_CHANGED',
      'MISMATCH',
      'The page displayed “' + response.sample.emptyVariant + '” instead of “' + probe.expected + '”.',
    )
  const signals = signalNodes(response.sample, probe)
  if (kind === 'search' && guard.emptySearchList) {
    return end(
      'SIGNAL_NOT_FOUND',
      'UNRESOLVED',
      response.sample.countedEmptyRef && response.sample.emptyVariant
        ? 'The results page showed 0 matches and “' + response.sample.emptyVariant + '”.'
        : 'The search returned no results.',
    )
  }
  if (signals.length !== 1) return end(signals.length ? 'AMBIGUOUS_SIGNAL' : 'SIGNAL_NOT_FOUND')
  if (
    (probe.fieldName || response.sample.documentId === filled.sample.documentId) &&
    wasVisible &&
    !filtered(response.sample)
  )
    return end('TRANSITION_UNCONFIRMED')
  if (probe.fieldName && kind === 'search' && !response.sample.resultSignals.includes(signals[0].ref))
    return end('AMBIGUOUS_RESULT_REGION')
  if (probe.retainQuery) {
    const after = eligible(response.sample, region, 'searchbox')
    if (
      after.length !== 1 ||
      after[0].name !== field.name ||
      after[0].locator !== field.locator ||
      !(await doc.perform(response.sample, { kind: 'matches', ref: after[0].ref, query }))
    )
      return end('FIELD_VALUE_UNCONFIRMED')
  }
  let signal = signals[0]
  if (!signal.enabled || !signal.locator) return end('SIGNAL_NOT_ACTIONABLE')
  if (kind === 'empty') {
    // A list that was held back or refused can look empty.
    if (guard.held && !guard.confirmedEmpty && !guard.emptySearchList) return end('OPAQUE_REQUEST_BLOCKED')
    if (!guard.emptySearchList || response.sample.countedEmptyRef !== signal.ref) {
      if (response.sample.matches) return end('UNRELATED_MATCHES', 'MISMATCH', 'Result items remain visible')
      if (response.sample.hiddenMatches) return end('HIDDEN_RESULT_ITEMS')
      if (!response.sample.emptySignals.includes(signal.ref)) return end('AMBIGUOUS_RESULT_REGION')
    }
    result.bindings.emptyResults = emptyResultSelector(result.bindings)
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
  // A discovery observation is a candidate for design, never a test verdict.
  if (discoverEmpty) return end('EMPTY_STATE_DISCOVERED', 'UNRESOLVED', signal.name)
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
  const passive = !scope.allowSearch && scope.loadResources && probes.every(p => p.kind === 'inspect')
  let resourceFailure = false
  const guard = await guardObserverPage(
    page,
    { ...scope, publicExamples: scope.allowSearch && probes.some(p => p.kind === 'search' || p.kind === 'empty') },
    passive
      ? reason => {
          // A missing decorative asset cannot negate a stable, enabled control. Scripts,
          // styles, data and render failures still prevent verification.
          if (requiredForVisibility(reason)) resourceFailure = true
        }
      : undefined,
  )
  const cdp = await page.context().newCDPSession(page)
  const approved = probes.flatMap(p =>
    [p.expected, p.fieldName].filter((s): s is string => !!s && !expectedTextIssue(s)),
  )
  const discoverEmpty =
    hooks.discoverEmpty === true &&
    probes.length === 1 &&
    probes[0].kind === 'empty' &&
    probes[0].expected === undefined &&
    !!probes[0].fieldName
  // Investigator can recognize a bounded empty notice while checking a live suggestion.
  // Keep the original assertion and never treat that notice as the expected result.
  const observeLiveEmpty =
    hooks.discoverEmpty === true &&
    probes.length === 1 &&
    probes[0].kind === 'search' &&
    probes[0].live === true &&
    !!probes[0].expected &&
    !!probes[0].fieldName
  const reader = await observerDocument(cdp, approved, scope.routes, false, discoverEmpty || observeLiveEmpty)
  const doc: DocumentReader = {
    ...reader,
    perform(sample, command) {
      const ref = (command.kind === 'submit' && !command.pressEnter && command.submit) || command.ref
      // Outline the control without holding up the action.
      void markJourneyElements(page, [sample.tree.find(node => node.ref === ref)?.locator])
      return reader.perform(sample, command)
    },
  }
  const state = captureState(doc, guard, page, scope, hooks, passive)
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
    if (done && (action !== 'fill' || probes.some(p => p.id === probeId && p.kind === 'type')))
      reset = action !== 'navigate'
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
        (!scope.allowSearch ||
          (publicReadPath(probe.route) && (!probe.detailRoute || publicReadPath(probe.detailRoute)))) &&
        (!probe.query || publicTerm(probe.query)) &&
        (probe.kind === 'inspect' || scope.allowSearch) &&
        (probe.kind !== 'detail' || scope.routes.includes(probe.detailRoute ?? ''))
      let navigationFailed = false
      if (allowed && (reset || page.url() !== scope.origin + probe.route)) {
        await act(probe.id, 'navigate', async () => {
          const url = guard.allow(probe.route)
          try {
            await page.goto(url, { waitUntil: 'load', timeout: passive ? 20000 : 7000 })
          } catch {
            // Only the initial read failed. A submitted interaction still requires reconciliation.
            navigationFailed = true
            return false
          }
          return !guard.blocked
        })
      }
      const ready: Read = sample =>
        group.every(p =>
          p.kind === 'inspect'
            ? signalNodes(sample, p).length
            : p.kind === 'activate' || p.kind === 'type'
              ? !!localTarget(sample, p.targetRole, p.fieldName, p.region ?? 'main')
              : eligible(sample, p.region ?? 'main', 'searchbox').length,
        )
      const initial =
        allowed && !navigationFailed && !guard.blocked ? await Promise.all(group.map(() => state.inspect(ready))) : []
      for (const [offset, item] of group.entries()) {
        const check =
          navigationFailed && !guard.blocked
            ? unresolvedCheck(item, 'DOCUMENT_UNAVAILABLE')
            : await verify(item, resourceFailure ? null : (initial[offset] ?? null), {
                scope,
                discoverEmpty,
                page,
                doc,
                guard,
                state,
                act,
              })
        await markJourneyElements(page, [check.bindings.result ?? check.bindings.field])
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

/** Sixty “Add to cart” buttons say no more than two, and two already show that the name is ambiguous. */
function repeatedTwice() {
  const seen = new Map<string, number>()
  return (node: ObserverNode) => {
    const key = node.role + node.region + node.name
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return count <= 2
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
  options?: {
    extended: boolean
    collectExamples?: boolean
    collectText?: boolean
    readDocument?: Parameters<typeof guardObserverPage>[3]
  },
) {
  const scope = observerScopeSchema.parse({ ...input, allowSearch: false, loadResources: true })
  const issues = new Set<string>()
  // Both passive reads use the longer document deadline and suppress background route prefetches.
  // A passive preview can describe stable visible controls even if unrelated resources fail.
  // Interactive verification continues to require a complete observation.
  const guard = await guardObserverPage(page, scope, reason => issues.add(reason), options?.readDocument)
  const cdp = await page.context().newCDPSession(page)
  try {
    const doc = await observerDocument(
      cdp,
      labels.filter(publicLiteral),
      scope.routes,
      Boolean(options?.collectExamples && !options.readDocument),
    )
    const state = captureState(doc, guard, page, scope, { before() {}, after() {}, observe() {}, check() {} })
    try {
      await page.goto(guard.allow(path), { waitUntil: 'load', timeout: 20000 })
    } catch {
      if (!guard.blocked) throw new Error('OBSERVER_EFFECT_UNCERTAIN')
    }
    await guard.settle()
    if (guard.blocked) throw new Error(guard.blocked, { cause: guard.redirect })
    const capture = await state.inspect(sample => sample.tree.some(node => !['main', 'banner'].includes(node.role)))
    if (guard.blocked) throw new Error(guard.blocked, { cause: guard.redirect })
    if (!capture || !guard.ready || capture.observation.route !== path) {
      if (mode === 'analysis') throw new Error('CAPTURE_UNAVAILABLE')
      return
    }
    if (capture.sample.access) throw new Error('SIGN_IN_REQUIRED')
    if (!capture.observation.complete) {
      for (const reason of capture.sample.limitations) issues.add(reason)
      if (!capture.sample.limitations.length) issues.add('unstable')
    }
    // Wait briefly for hydrated lists even when the header was ready first.
    // Read public labels independently of the control cap and viewport.
    let examples: Awaited<ReturnType<typeof visibleExamples>> = []
    if (mode === 'analysis' && options?.collectExamples && !options.readDocument) {
      for (let i = 0; i < 7 && !guard.blocked; i++) {
        if (i) await delay(180)
        if (!guard.ready) continue
        examples = await visibleExamples(cdp).catch(() => [])
        if (examples.length) break
      }
    }
    if (guard.blocked || !guard.ready)
      throw new Error(guard.blocked ?? 'CAPTURE_UNAVAILABLE', { cause: guard.redirect })
    // Data that was held back can leave a list out, so the page is described as partial but still explored.
    const partial = issues.has('held') || [...issues].some(requiredForVisibility)
    const text =
      options?.collectText && !options.readDocument ? await visibleText(cdp).catch(() => undefined) : undefined
    const controls = capture.sample.tree
      .filter(node => !['banner', 'main', 'item', 'text'].includes(node.role))
      .filter(repeatedTwice())
      .slice(0, options?.extended ? 96 : 24)
      .map(({ name, role, region, enabled }) => ({ name, role, region, enabled }))
    if (mode === 'analysis' && partial) {
      if (issues.has('frame')) throw new Error('FRAME_PRESENT')
      if (issues.has('unstable')) throw new Error('UNSTABLE_PAGE')
      if (
        !controls.some(control => control.enabled && ['searchbox', 'textbox', 'button', 'link'].includes(control.role))
      )
        throw new Error('NO_PUBLIC_CONTROLS')
    }
    await markJourneyElements(
      page,
      capture.sample.tree
        .filter(node => !['banner', 'main', 'item', 'text'].includes(node.role))
        .map(node => node.locator),
    )
    return {
      controls,
      ...(examples.length && { examples }),
      ...text,
      links: capture.sample.links.map(link => link.route).filter(r => !options?.extended || publicReadPath(r)),
      partial,
      issues: partial ? [...issues].sort() : [],
    }
  } finally {
    guard.disarm()
    await cdp.detach().catch(() => undefined)
  }
}
