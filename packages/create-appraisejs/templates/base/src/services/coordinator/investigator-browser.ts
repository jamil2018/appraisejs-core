import { publicReadPath, publicTerm } from '../../../packages/cucumber-runtime/src/verified-navigation'
import { expectedTextIssue } from '@/lib/quality-journey/designer'
import { redactSecrets } from '@/services/conversation/shared-project-data'
import { seriousControl } from '../../../packages/cucumber-runtime/src/sensitive-actions'
import { sensitivePage } from './analysis-browser-grant'
import { experimentSchema, type Experiment, type Observation } from './investigation-tools'
import { inspectAnalysisPage, observeJourney } from './journey-observer'
import { readPublicExamples } from './journey-public-examples'
import {
  observerScopeSchema,
  type ObserverCheck,
  type ObserverProbe,
  type ObserverScope,
} from './journey-observer-contract'
import { startJourneyObserver } from './journey-observer-runtime'
import { needsInteractionPermission } from './journey-observer-document'

export function investigationRoutes(
  grant: { baseUrl: string; environmentId: string; scopeVersion: number; pages?: string[]; startPath?: string },
  start: string | undefined,
  frozen: {
    routes: string[]
    environmentBindings: { environmentId: string; targetOrigin: string; scopeVersion: number }[]
  } | null,
  observed?: { path: string; observed?: boolean }[],
) {
  const base = new URL(grant.baseUrl)
  // A later approved scenario can start on a different observed page from the initial brief.
  // Intersect the sealed scenario with the approved Discovery and environment before rechecking it.
  const original = grant.pages ?? [grant.startPath ?? base.pathname]
  const approved = frozen?.environmentBindings.some(
    binding =>
      binding.environmentId === grant.environmentId &&
      binding.targetOrigin === base.origin &&
      binding.scopeVersion === grant.scopeVersion,
  )
  return (start ? [start] : original).filter(
    path =>
      !sensitivePage(base.origin, path) &&
      (original.includes(path) ||
        (approved && frozen?.routes.includes(path) && observed?.some(page => page.observed && page.path === path))),
  )
}

type BrowserInput = { scope: ObserverScope; signal: AbortSignal; pageText: boolean }

const blocked = (action: Experiment, detail: string): Observation => ({
  probe: action.purpose,
  outcome: 'blocked',
  detail,
})
const unknown = (action: Experiment, detail: string): Observation => ({
  probe: action.purpose,
  outcome: 'unknown',
  detail,
})

function isPublicAction(scope: ObserverScope, action: Experiment) {
  if (
    !scope.routes.includes(action.route) ||
    !publicReadPath(action.route) ||
    sensitivePage(scope.origin, action.route)
  )
    return false
  if (action.field && expectedTextIssue(action.field)) return false
  if (action.tool !== 'inspect' && (seriousControl(action.field) || needsInteractionPermission(action.field)))
    return false
  if (action.value && !publicTerm(action.value)) return false
  if (action.expected && expectedTextIssue(action.expected)) return false
  if (action.tool !== 'inspect' && !scope.allowSearch) return false
  if (action.tool === 'submit' && (action.role !== 'searchbox' || !action.field || !action.value || !action.expected))
    return false
  if (action.tool === 'fill' && (!['searchbox', 'textbox'].includes(action.role) || !action.field || !action.value))
    return false
  if (action.tool === 'fill' && action.role === 'textbox' && !action.expected) return false
  if (action.tool === 'activate' && (!action.field || !action.expected)) return false
  return true
}

function summary(check: ObserverCheck | undefined, action: Experiment): Observation {
  if (!check) return unknown(action, 'The browser returned no verified observation.')
  if (check.reason === 'UNSUPPORTED_FORM') return unknown(action, check.reason)
  if (check.status === 'PERMISSION' || check.effect)
    return blocked(action, 'The guarded browser did not authorize this interaction.')
  if (
    action.tool === 'fill' &&
    action.role === 'searchbox' &&
    action.expected &&
    check.status === 'UNRESOLVED' &&
    check.reason === 'SIGNAL_NOT_FOUND' &&
    check.signal === 'Live search showed an empty result state.'
  )
    return {
      probe: action.purpose,
      outcome: 'absent',
      detail: 'Live suggestions showed an explicit empty state without submitting.',
    }
  if (
    action.tool === 'submit' &&
    check.reason === 'SIGNAL_NOT_FOUND' &&
    (check.signal === 'The search returned no results.' ||
      check.signal.startsWith('The results page showed 0 matches and '))
  )
    return {
      probe: action.purpose,
      outcome: 'absent',
      detail: 'A submitted public search produced a confirmed empty results list.',
    }
  if (check.status === 'VERIFIED') {
    const signal = redactSecrets(check.signal)
    // Accepting text into a field, showing a live suggestion, and returning a
    // result after submission are three distinct observations. Keep their
    // evidence separate so a successful fill cannot imply a successful search.
    const verifiedReason =
      action.tool === 'fill'
        ? action.role === 'searchbox' && !action.expected
          ? 'VALUE_ACCEPTED'
          : action.role === 'searchbox'
            ? 'LIVE_RESULT_OBSERVED'
            : 'OBSERVED_CHANGE'
        : action.tool === 'submit'
          ? 'TRANSITION_OBSERVED'
          : 'OBSERVED_CHANGE'
    if (check.reason !== verifiedReason) return unknown(action, `The ${action.tool} result could not be classified.`)
    const detail =
      verifiedReason === 'VALUE_ACCEPTED'
        ? 'The visible field accepted the value. No suggestion or submitted result was verified.'
        : verifiedReason === 'LIVE_RESULT_OBSERVED'
          ? `A live suggestion appeared after entering the value. ${signal}`
          : verifiedReason === 'TRANSITION_OBSERVED'
            ? `The expected result appeared after submission. ${signal}`
            : `The expected change appeared after interaction. ${signal}`
    return {
      probe: action.purpose,
      outcome: 'observed',
      detail: expectedTextIssue(signal) ? verifiedReason : detail.slice(0, 4000),
    }
  }
  return unknown(action, check.reason)
}

function probe(action: Experiment, pressEnter = false): ObserverProbe {
  const common = {
    id: action.purpose.slice(0, 256),
    route: action.route,
    region: action.region,
    fieldName: action.field,
  }
  if (action.tool === 'submit')
    return {
      ...common,
      kind: 'search',
      targetRole: 'searchbox',
      query: action.value,
      expected: action.expected,
      ...(pressEnter ? { pressEnter: true as const } : {}),
    }
  if (action.tool === 'fill' && action.role === 'searchbox')
    return action.expected
      ? {
          ...common,
          kind: 'search',
          targetRole: 'searchbox',
          query: action.value,
          expected: action.expected,
          live: true,
        }
      : { ...common, kind: 'fill', targetRole: 'searchbox', query: action.value }
  if (action.tool === 'fill')
    return { ...common, kind: 'type', targetRole: 'textbox', query: action.value, expected: action.expected }
  return { ...common, kind: 'activate', targetRole: action.role, expected: action.expected }
}

async function inspect(
  scope: ObserverScope,
  action: Experiment,
  signal: AbortSignal,
  pageText: boolean,
): Promise<Observation> {
  const browser = await startJourneyObserver().catch(() => undefined)
  if (!browser) return unknown(action, 'The browser could not start.')
  const abort = () => void browser.close().catch(() => undefined)
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    const result = await inspectAnalysisPage(browser.page, scope, action.route, [], 'analysis', {
      extended: true,
      collectExamples: true,
      collectText: pageText,
    })
    signal.throwIfAborted()
    if (!result) return unknown(action, 'The page did not provide a reliable observation.')
    const examples = result.examples?.length
      ? result.examples
      : ((
          await readPublicExamples(
            { ...scope, routes: [action.route], allowSearch: false },
            action.route,
            false,
            false,
          ).catch(() => undefined)
        )?.examples ?? [])
    signal.throwIfAborted()
    const visible = {
      controls: result.controls.slice(0, 16).map(control => ({ ...control, name: control.name.slice(0, 120) })),
      examples: examples.slice(0, 6),
      links: result.links.slice(0, 8).map(link => link.slice(0, 120)),
      ...(pageText && { headings: result.headings?.slice(0, 8), text: result.text?.slice(0, 4) }),
      partial: result.partial,
    }
    let detail = JSON.stringify(visible)
    if (detail.length > 3900)
      detail = JSON.stringify({ ...visible, text: [], headings: [], links: [], controls: visible.controls.slice(0, 8) })
    if (detail.length > 4000)
      detail = JSON.stringify({ partial: visible.partial, examples: visible.examples.slice(0, 3), truncated: true })
    return {
      probe: action.purpose,
      outcome: result.partial && !examples.length ? 'unknown' : 'observed',
      detail,
    }
  } catch {
    return unknown(action, 'The page could not be inspected reliably.')
  } finally {
    signal.removeEventListener('abort', abort)
    await browser.close().catch(() => undefined)
  }
}

async function execute(
  scope: ObserverScope,
  action: Experiment,
  signal: AbortSignal,
  pressEnter = false,
): Promise<Observation> {
  const browser = await startJourneyObserver().catch(() => undefined)
  if (!browser) return unknown(action, 'The browser could not start.')
  const abort = () => void browser.close().catch(() => undefined)
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    const checks = await observeJourney(browser.page, scope, [probe(action, pressEnter)], {
      ...(action.tool === 'fill' && action.role === 'searchbox' && action.expected && { discoverEmpty: true as const }),
      before() {
        signal.throwIfAborted()
      },
      after() {},
      observe() {},
      check() {},
    })
    signal.throwIfAborted()
    return summary(checks[0], action)
  } catch {
    return unknown(action, 'The browser action could not be verified.')
  } finally {
    signal.removeEventListener('abort', abort)
    await browser.close().catch(() => undefined)
  }
}

/** Ephemeral signed-out observations. The model selects the next experiment, the observer enforces scope. */
export function createInvestigationBrowser({ scope: input, signal, pageText }: BrowserInput) {
  const scope = observerScopeSchema.parse(input)
  return {
    async run(raw: Experiment): Promise<Observation> {
      const parsed = experimentSchema.safeParse(raw)
      if (!parsed.success)
        return blocked({ purpose: 'Invalid experiment' } as Experiment, 'The requested experiment was invalid.')
      const action = parsed.data
      if (signal.aborted) return unknown(action, 'The investigation was interrupted.')
      if (!isPublicAction(scope, action))
        return blocked(action, 'The experiment exceeds the approved public browser scope.')
      if (action.tool === 'inspect') return inspect(scope, action, signal, pageText)
      const first = await execute(scope, action, signal)
      if (action.tool === 'submit' && first.detail === 'UNSUPPORTED_FORM' && !signal.aborted)
        return execute(scope, action, signal, true)
      return first
    },
  }
}
