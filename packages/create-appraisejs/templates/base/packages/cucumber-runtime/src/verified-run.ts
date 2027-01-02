import { visibleSearchSample, type PublicExample } from './public-examples.ts'
import { selectPublicData, bindVerifiedStep, type DataRule } from './verified-data.ts'
import type { Page } from 'playwright'
import {
  bindSearchDestination,
  publicTerm,
  publicReadPath,
  publicControlDestination,
  changeResultPage,
  guardVerifiedPage,
  requiredForVisibility,
} from './verified-navigation.ts'
import {
  localTarget,
  interactionSignals,
  needsInteractionPermission,
  narrowedResults,
  liveSearchSignals,
  observerDocument,
  policyLimitedVisibility,
  type Sample,
} from './verified-document.ts'
import { hardToUndo, seriousControl, type PermissionAnswer, type PermissionRequest } from './sensitive-actions.ts'

/** Supplied by the hashed support module after the preparation and target bindings are checked. */
// A design can establish the input and transition before the required
// output exists. Only an exact, unique result at execution can pass.
export function expectedTextSelector(text: string) {
  return ':text-is(' + JSON.stringify(text) + '):visible'
}
export type VerifiedRun = {
  loadResources?: boolean
  dataRule?: DataRule
  live?: true
  initialQuery?: string
  caseId: string
  origin: string
  route: string
  detailRoute?: string
  kind: 'activate' | 'type' | 'inspect' | 'fill' | 'search' | 'detail' | 'empty' | 'blank'
  region?: 'main' | 'header'
  targetRole?: string
  fieldName?: string
  pressEnter?: true
  retainQuery?: true
  expected?: string
  query?: string
  bindings: Partial<
    Record<
      'permission' | 'destination' | 'mode' | 'field' | 'submit' | 'link' | 'result' | 'emptyResults' | 'usable',
      string
    >
  >
  operations: string[]
  searchSetup?: {
    dataRule?: DataRule
    query: string
    expected: string
    retainQuery?: true
    bindings: VerifiedRun['bindings']
    operationCount: number
  }
}

function refuse(): never {
  throw new Error('The approved anonymous browser scope or page state changed. Review the affected Journey check.')
}

class MissingPublicData extends Error {
  constructor() {
    super('Test data unavailable. No eligible public record was found for the approved step.')
  }
}

const resultSteps = [
  'browser.synchronization.wait.for.element.state',
  'browser.assertions.visible',
  'browser.text.assertion.assert.element.equals.text',
]
/** Quote only short, ordinary text that needs no escaping in the report. */
const quotable = (text: string) =>
  text.length <= 80 &&
  /^[\p{L}\p{M}\p{N} .,!?:;()'’$€£%&/–—_-]+$/u.test(text) &&
  !/\d{5}|[\p{L}\p{N}_-]{32}|\b(?:password|secret|token|credential|authorization|bearer)\b/iu.test(text)

/** These explain a stop that is not a defect in the tested site, so their exact words reach the report. */
class RunPermissionError extends Error {}
const permissionMessages: Record<string, string> = {
  PERMISSION_REFUSED: 'Permission refused. Appraise did not send the change, so this test stopped.',
  PERMISSION_EXPIRED: 'Permission not given in time. Appraise did not send the change, so this test stopped.',
  PERMISSION_TOO_LATE:
    'The page stopped waiting before permission was given. Appraise did not send the change, so this test stopped.',
}

export async function guardVerifiedRun(
  page: Page,
  reviewed: VerifiedRun,
  ask?: (
    request: PermissionRequest & { caseId: string; control: string; hardToUndo: boolean },
  ) => Promise<PermissionAnswer>,
) {
  const mayChange = reviewed.bindings.permission === 'ask'
  if (mayChange && (!ask || !['activate', 'type'].includes(reviewed.kind) || !reviewed.fieldName)) refuse()
  const { origin, detailRoute, operations, region = 'main', searchSetup } = reviewed
  if (
    reviewed.live &&
    (searchSetup ||
      detailRoute ||
      !['search', 'empty'].includes(reviewed.kind) ||
      !reviewed.fieldName ||
      !reviewed.query ||
      !reviewed.expected ||
      reviewed.bindings.mode !== 'live' ||
      reviewed.bindings.destination ||
      reviewed.bindings.submit ||
      reviewed.pressEnter ||
      operations.some(id => id === 'browser.mouse.click' || id === 'browser.keyboard.press.key.on.element'))
  )
    refuse()
  if (
    searchSetup &&
    (reviewed.kind !== 'search' ||
      !reviewed.pressEnter ||
      detailRoute ||
      !reviewed.query ||
      !reviewed.expected ||
      !reviewed.fieldName ||
      searchSetup.bindings.mode !== 'keyboard' ||
      reviewed.bindings.mode !== 'keyboard' ||
      !searchSetup.bindings.destination ||
      !reviewed.bindings.destination ||
      searchSetup.bindings.field !== reviewed.bindings.field ||
      searchSetup.operationCount <= 0 ||
      searchSetup.operationCount >= operations.length)
  )
    refuse()
  let policy: VerifiedRun = searchSetup
    ? { ...reviewed, ...searchSetup, dataRule: searchSetup.dataRule, kind: 'empty' }
    : reviewed
  let { route, bindings, expected, query = '' } = policy
  const routes = detailRoute ? [route, detailRoute] : [route]
  const scope = {
    origin,
    routes,
    loadResources: policy.loadResources,
    allowSearch: policy.kind !== 'inspect',
    publicExamples: !!policy.dataRule || policy.kind === 'search' || policy.kind === 'empty',
    ...(mayChange && {
      ask: (request: PermissionRequest) => {
        const control = reviewed.fieldName!
        const { pathname, search } = new URL(request.url)
        const serious = hardToUndo(control, { ...request, path: pathname + search })
        return ask!({ ...request, caseId: reviewed.caseId, control, hardToUndo: serious })
      },
    }),
  }
  const passive =
    policy.kind === 'inspect' &&
    policy.loadResources &&
    !detailRoute &&
    operations.every(operation =>
      [
        'browser.navigation.goto',
        'browser.navigation.assertion.assert.url.route.equals',
        'browser.synchronization.wait.for.element.state',
        'browser.assertions.visible',
        'browser.text.assertion.assert.element.equals.text',
        'browser.element.state.assertion.assert.element.enabled',
      ].includes(operation),
    )
  let resourceFailure = false
  const network = await guardVerifiedPage(
    page,
    scope,
    passive
      ? reason => {
          if (requiredForVisibility(reason)) resourceFailure = true
        }
      : undefined,
  )
  const session = await page.context().newCDPSession(page)
  const labels = [...new Set([expected, reviewed.expected, policy.fieldName])].filter((s): s is string => !!s)
  const doc = await observerDocument(session, labels, routes)
  let resolvedReview = reviewed
  let original = policy
  const local = policy.kind === 'activate' || policy.kind === 'type'
  let next = 0
  let field: { ref: string; documentId: string } | undefined
  let submitted: Sample | undefined
  let opened = false
  let liveBefore: Sample | undefined
  let liveFill = 0
  let activeQuery = query
  const keyboardMode = () => bindings.mode === 'keyboard' || (!!policy.live && bindings.mode === 'live')
  function recordsForSetup(rule: DataRule, title: string, records: PublicExample[]) {
    if (!rule.setup) return
    const base =
      rule.setup === 'FIRST'
        ? records.find(record => record.role !== 'option' && publicTerm(record.title))?.title
        : title
    if (!base) throw new MissingPublicData()
    const value = rule.setup === 'TYPO' ? base + 'x' : base
    if (value.length > 80) throw new MissingPublicData()
    return value
  }

  function refuseBlocked(): never {
    const message = permissionMessages[network.blocked ?? '']
    if (message) throw new RunPermissionError(message)
    refuse()
  }

  async function sample() {
    if (!network.ready) refuseBlocked()
    const state = await doc.read()
    if (
      !network.ready ||
      resourceFailure ||
      state.access ||
      (!state.complete && !(passive && policyLimitedVisibility(state)))
    )
      refuse()
    return state
  }
  /** Says that the approved text was missing, only when a settled public page shows that it was. */
  async function missedText() {
    if (!resultSteps.includes(operations[next - 1]!) || !expected || (!bindings.result && !bindings.link)) return
    try {
      if (network.blocked) return
      await sample()
      const page = await doc.nearest(expected)
      if (!page || network.blocked) return
      // Text chosen from the current page belongs to the site's visitors, so it is never quoted.
      if (reviewed.dataRule || searchSetup?.dataRule || !quotable(expected))
        return 'The expected text was not on the page.'
      const closest = page.closest && quotable(page.closest) ? ` The closest text was "${page.closest}".` : ''
      return `The exact text "${expected}" was not on the page.${closest}`
    } catch {
      return
    }
  }
  async function discover() {
    if (!reviewed.dataRule && !searchSetup?.dataRule) return
    if (detailRoute || page.url() !== origin + route) refuse()
    const initial = await sample()
    const resolve = async (plan: VerifiedRun) => {
      const rule = plan.dataRule
      if (!rule) return plan
      if (!plan.query || !plan.expected || !['search', 'empty', 'type'].includes(plan.kind) || plan.bindings.permission)
        refuse()
      let previous: ReturnType<typeof selectPublicData>
      let chosen: typeof previous
      let selectedRecords: PublicExample[] = []
      const deadline = Date.now() + 3000
      for (;;) {
        const { examples: records, absent } = await visibleSearchSample(
          session,
          rule.variant === 'BODY_WORD',
          rule.articlesOnly,
          plan.kind === 'empty',
        )
        chosen = selectPublicData(rule, records, absent)
        if (chosen && previous?.title === chosen.title && previous.query === chosen.query) {
          selectedRecords = records
          break
        }
        if (Date.now() >= deadline) throw new MissingPublicData()
        previous = chosen
        await new Promise(resolve => setTimeout(resolve, 125))
        await network.settle()
        if ((await sample()).documentId !== initial.documentId || page.url() !== origin + route) refuse()
      }
      if ((plan.kind === 'empty') !== !chosen.expected || chosen.query === plan.fieldName) refuse()
      if (
        plan.kind === 'type' &&
        (!plan.fieldName ||
          !/^filter\b/i.test(plan.fieldName) ||
          needsInteractionPermission(plan.fieldName) ||
          rule.variant !== 'MATCH')
      )
        refuse()
      const current = plan.kind === 'type' ? plan.expected : (chosen.expected ?? plan.expected)
      const updated = { ...plan.bindings }
      if (updated.result === expectedTextSelector(plan.expected))
        updated.result =
          plan.live && region === 'header'
            ? ':is(header,[role=banner]) ' + expectedTextSelector(current)
            : expectedTextSelector(current)
      if (updated.destination)
        updated.destination = bindSearchDestination(updated.destination, plan.query, chosen.query)
      labels.push(current)
      const first = rule.setup ? recordsForSetup(rule, chosen.title, selectedRecords) : undefined
      return {
        ...plan,
        bindings: updated,
        expected: current,
        query: chosen.query,
        ...(first && { initialQuery: first }),
      }
    }
    resolvedReview = await resolve(reviewed)
    policy = searchSetup ? await resolve(original) : resolvedReview
    if ((await sample()).documentId !== initial.documentId || page.url() !== origin + route) refuse()
    ;({ bindings, expected, query = '' } = policy)
    activeQuery = policy.initialQuery ?? query
  }

  function bindOperation(index: number) {
    if (!policy.dataRule) return
    const operation = operations[index]
    const edit = operation === 'browser.forms.fill' || operation === 'browser.assertions.value'
    const filled = operations.slice(0, index + 1).filter(id => id === 'browser.forms.fill').length
    const liveFirst = !!policy.live && !!policy.initialQuery && filled === 1
    const selectedQuery = liveFirst ? policy.initialQuery! : query
    const selectedOriginal = liveFirst ? (original.initialQuery ?? original.query!) : original.query!
    const assertText = operation === 'browser.text.assertion.assert.element.equals.text'
    const result =
      (submitted || (policy.live && index >= operations.length - 3)) &&
      bindings.result !== original.bindings.result &&
      (assertText ||
        operation === 'browser.synchronization.wait.for.element.state' ||
        operation === 'browser.assertions.visible')
    bindVerifiedStep(page, {
      operation,
      ...(edit
        ? { input: { name: 'value' as const, approved: selectedOriginal, current: selectedQuery } }
        : assertText
          ? { input: { name: 'elementText' as const, approved: original.expected!, current: expected! } }
          : {}),
      ...(result && { result: { approved: original.bindings.result!, current: bindings.result! } }),
    })
  }
  function search(state: Sample, selector: string | undefined) {
    const fields = state.tree.filter(n => n.role === 'searchbox' && n.region === region)
    const target = fields[0]
    if (
      fields.length !== 1 ||
      !target?.enabled ||
      !selector ||
      target.locator !== selector ||
      (policy.fieldName && target.name !== policy.fieldName)
    )
      refuse()
    return target
  }
  function signal(state: Sample, selector: string | undefined) {
    const byText =
      expected &&
      selector === expectedTextSelector(expected) &&
      ['search', 'empty', 'activate', 'type'].includes(policy.kind)
    const results = state.tree.filter(
      n =>
        n.name === expected &&
        (!n.loose || !!policy.targetRole) &&
        n.enabled &&
        !!n.locator &&
        (byText || n.locator === selector),
    )
    if (!expected || !selector || results.length !== 1) refuse()
    const target = results[0]
    if (
      policy.kind === 'inspect' &&
      ((policy.targetRole && target.role !== policy.targetRole) ||
        (policy.region && target.region !== policy.region) ||
        (!state.complete && target.role === 'text'))
    )
      refuse()
    if (
      state.tree.filter(n => n.name === expected && n.region === target.region && n.role === target.role).length !== 1
    )
      refuse()
    if (
      submitted &&
      (policy.fieldName || submitted.documentId === state.documentId) &&
      submitted.tree.some(n => n.name === expected && n.region === target.region && n.role === target.role) &&
      !(policy.kind === 'search' && policy.fieldName && narrowedResults(submitted, state, expected))
    )
      refuse()
    return target
  }
  async function before(index: number) {
    if (index !== next++ || index >= operations.length || network.blocked) refuse()
    if (index === 0) {
      if (operations[0] !== 'browser.navigation.goto') refuse()
      network.allow(route)
      return
    }
    if (index === 1) await discover()
    if (policy.live && operations[index] === 'browser.forms.fill') {
      if (liveFill === 1 && policy.initialQuery) network.beginFollowUp(route)
      liveFill++
      activeQuery = policy.initialQuery && liveFill === 1 ? policy.initialQuery : query
    }
    bindOperation(index)
    const action = operations[index]
    if (!network.ready) refuse()
    if (action === 'browser.synchronization.wait.for.element.state') return
    const state = await sample()
    if (local && (action === 'browser.mouse.click' || action === 'browser.forms.fill')) {
      const intent = localTarget(state, policy.targetRole, policy.fieldName, region)
      if (
        submitted ||
        !intent ||
        !policy.fieldName ||
        !bindings.field ||
        intent.node.locator !== bindings.field ||
        // Typing personal details needs its earlier approval. A click asks about the request it sends.
        (policy.kind === 'type' && needsInteractionPermission(policy.fieldName) && !bindings.permission) ||
        (policy.kind === 'activate') !== (action === 'browser.mouse.click') ||
        (policy.kind === 'type' && (!query || policy.targetRole !== 'textbox')) ||
        (intent.destination &&
          (!publicControlDestination(intent.destination) || intent.destination !== (bindings.destination ?? route))) ||
        interactionSignals(state, expected).length
      )
        refuse()
      submitted = state
      field = { ref: intent.node.ref, documentId: state.documentId }
      network.interact({
        route,
        destination: intent.destination,
        replayUrl: bindings.destination ?? route,
        discoverNavigation: policy.kind === 'activate',
        ...(mayChange && {
          control: intent.node.locator!,
          sensitive: needsInteractionPermission(policy.fieldName) || seriousControl(policy.fieldName),
        }),
        ...(policy.kind === 'type' && { query }),
      })
      return
    }
    if (action === 'browser.forms.fill' || action === 'browser.input.clear') {
      const target = search(state, bindings.field)
      if (policy.live) liveBefore = state
      const intent = state.fields.find(f => f.ref === target.ref)
      if (policy.kind !== 'fill' && (!intent || (!policy.live && !!intent.keyboard !== keyboardMode()))) refuse()
      if (intent?.keyboard || policy.live)
        network.watchInput(
          policy.kind === 'search' || policy.kind === 'empty' ? activeQuery : undefined,
          policy.fieldName,
        )
      field = { ref: target.ref, documentId: state.documentId }
    }
    if (
      action === 'browser.assertions.value' ||
      action === 'browser.mouse.click' ||
      action === 'browser.keyboard.press.key.on.element'
    ) {
      if (submitted) {
        if (policy.retainQuery && action === 'browser.assertions.value') {
          const target = search(state, bindings.field)
          if (!(await doc.perform(state, { kind: 'matches', ref: target.ref, query }))) refuse()
          return
        }
        if (!detailRoute || opened || action !== 'browser.mouse.click') refuse()
        const target = signal(state, bindings.link)
        if (!state.links.some(link => link.ref === target.ref && link.route === detailRoute)) refuse()
        opened = true
        network.allow(detailRoute)
        return
      }
      const target = search(state, bindings.field)
      if (
        !field ||
        field.ref !== target.ref ||
        field.documentId !== state.documentId ||
        !(await doc.perform(state, { kind: 'matches', ref: target.ref, query: activeQuery }))
      )
        refuse()
      if (action === 'browser.assertions.value') return
      const form = state.fields.find(item => item.ref === field?.ref)
      if (!form || !!form.keyboard !== keyboardMode()) refuse()
      if (action === 'browser.mouse.click') {
        if (
          !bindings.submit ||
          !form.submit ||
          !state.tree.some(node => node.ref === form.submit && node.locator === bindings.submit && node.enabled)
        )
          refuse()
      } else if ((form.submit && !policy.pressEnter) || bindings.submit) refuse()
      submitted = state
      if (!form.keyboard && (policy.kind === 'search' || policy.kind === 'empty') && query && policy.fieldName)
        network.watchInput(query, policy.fieldName)
      if (form.keyboard) {
        if (!(await doc.perform(state, { kind: 'keyboard', ref: target.ref, query }))) refuse()
        network.interact({
          route,
          query,
          keyboardSearch: true,
          replayUrl: bindings.destination ?? route,
          emptyMessage: policy.kind === 'empty' ? expected : undefined,
        })
      } else if (form.actionPath) {
        if (
          !bindings.destination ||
          !publicReadPath(form.actionPath) ||
          new URL(bindings.destination, origin).pathname !== form.actionPath
        )
          refuse()
        network.interact({ route, query, destination: form.actionPath })
      } else network.allow(route, form.name ? { name: form.name, value: query } : undefined)
      return
    }
    if (action === 'browser.text.assertion.assert.element.equals.text') {
      if (policy.live) {
        if (
          !liveBefore ||
          !expected ||
          liveSearchSignals(liveBefore, state, expected, region, policy.kind === 'empty').length !== 1
        )
          refuse()
      } else signal(state, detailRoute && !opened ? bindings.link : bindings.result)
    }
    if (action === 'browser.element.state.assertion.assert.element.enabled') {
      if (policy.kind === 'inspect') signal(state, bindings.result)
      else search(state, bindings.usable)
    }
  }
  async function after(index: number) {
    // Match the design observation's stability window. Let debounced input
    // handlers finish while the original document is still guarded.
    if (keyboardMode() && operations[index] === 'browser.forms.fill')
      await new Promise(resolve => setTimeout(resolve, 300))
    await network.settle()
    if (index !== next - 1 || !network.ready) refuseBlocked()
    if (policy.live) {
      if (page.url() !== origin + route || network.suppressed || network.blocked) refuse()
      if (index === operations.length - 1) {
        const state = await sample()
        const fieldNode = search(state, bindings.field)
        if (
          !field ||
          field.documentId !== state.documentId ||
          field.ref !== fieldNode.ref ||
          !(await doc.perform(state, { kind: 'matches', ref: field.ref, query }))
        )
          refuse()
        if (
          !liveBefore ||
          !expected ||
          !bindings.result ||
          liveSearchSignals(liveBefore, state, expected, region, policy.kind === 'empty').length !== 1
        )
          refuse()
        network.disarm()
      }
      return
    }
    if (bindings.mode !== 'keyboard' || submitted) network.disarm()
    const setupComplete = next === searchSetup?.operationCount
    if (!setupComplete && next !== operations.length) return
    const state = await sample()
    const url = new URL(page.url())
    if (
      url.origin !== origin ||
      (detailRoute && !opened) ||
      (bindings.destination
        ? url.pathname + url.search + url.hash !== bindings.destination
        : mayChange
          ? !changeResultPage(url)
          : url.pathname !== (detailRoute ?? route) ||
            ((local || bindings.mode === 'keyboard') && (url.search || url.hash)))
    )
      refuse()
    if (network.suppressed && ((policy.kind === 'empty' && !network.confirmedEmpty) || !bindings.destination)) refuse()
    if (policy.kind === 'fill') return
    if (policy.kind !== 'inspect' && !submitted) refuse()
    const target = signal(state, bindings.result)
    if (local) {
      const signals = interactionSignals(state, expected)
      if (!submitted || !field || signals.length !== 1 || signals[0].ref !== target.ref) refuse()
      if (
        policy.kind === 'type' &&
        (field.documentId !== state.documentId ||
          !(await doc.perform(state, { kind: 'matches', ref: field.ref, query })))
      )
        refuse()
    }
    if (
      policy.kind === 'search' &&
      (network.emptySearchList || (policy.fieldName && !state.resultSignals.includes(target.ref)))
    )
      refuse()
    if (policy.kind === 'empty' && network.held && !network.confirmedEmpty && !network.emptySearchList) refuse()
    if (
      policy.kind === 'empty' &&
      !(network.emptySearchList && state.countedEmptyRef === target.ref) &&
      (state.matches || state.hiddenMatches || !state.emptySignals.includes(target.ref))
    )
      refuse()
    if (policy.kind === 'blank') search(state, bindings.usable)
    if (setupComplete) {
      if (!bindings.destination || policy.kind !== 'empty') refuse()
      search(state, bindings.field)
      network.beginFollowUp(bindings.destination)
      route = url.pathname
      submitted = field = undefined
      original = reviewed
      policy = resolvedReview
      bindings = policy.bindings
      expected = policy.expected
      query = policy.query!
      activeQuery = query
    }
  }
  // Driver messages may contain network URLs, selector strings, query values and page text.
  return {
    before: (index: number) =>
      before(index).catch(async error => {
        if (error instanceof MissingPublicData || error instanceof RunPermissionError) throw error
        const missed = index === next - 1 && (await missedText())
        if (missed) throw new Error(missed)
        refuse()
      }),
    after: (index: number) =>
      after(index).catch(error => {
        if (error instanceof RunPermissionError) throw error
        refuse()
      }),
    missedText,
    complete: () => {
      if (network.blocked || next !== operations.length || policy !== resolvedReview) refuse()
    },
  }
}
