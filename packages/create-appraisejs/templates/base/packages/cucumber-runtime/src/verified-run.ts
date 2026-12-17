import type { Page } from 'playwright'
import {
  publicReadPath,
  publicControlDestination,
  guardVerifiedPage,
  requiredForVisibility,
} from './verified-navigation.ts'
import {
  localTarget,
  interactionSignals,
  needsInteractionPermission,
  narrowedResults,
  observerDocument,
  policyLimitedVisibility,
  type Sample,
} from './verified-document.ts'

/** Supplied by the hashed support module after the preparation and target bindings are checked. */
// A design can establish the input and transition before the required
// output exists. Only an exact, unique result at execution can pass.
export function expectedTextSelector(text: string) {
  return ':text-is(' + JSON.stringify(text) + '):visible'
}
export type VerifiedRun = {
  loadResources?: boolean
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

export async function guardVerifiedRun(page: Page, reviewed: VerifiedRun) {
  const { origin, detailRoute, operations, region = 'main', searchSetup } = reviewed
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
  let policy: VerifiedRun = searchSetup ? { ...reviewed, ...searchSetup, kind: 'empty' } : reviewed
  let { route, bindings, expected, query = '' } = policy
  const routes = detailRoute ? [route, detailRoute] : [route]
  const scope = {
    origin,
    routes,
    loadResources: policy.loadResources,
    allowSearch: policy.kind !== 'inspect',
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
  const doc = await observerDocument(
    session,
    [...new Set([expected, reviewed.expected, policy.fieldName])].filter((s): s is string => !!s),
    routes,
  )
  const local = policy.kind === 'activate' || policy.kind === 'type'
  let next = 0
  let field: { ref: string; documentId: string } | undefined
  let submitted: Sample | undefined
  let opened = false

  async function sample() {
    if (!network.ready) refuse()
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
      n => n.name === expected && n.enabled && !!n.locator && (byText || n.locator === selector),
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
        (needsInteractionPermission(policy.fieldName) && bindings.permission !== 'approved') ||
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
        ...(policy.kind === 'type' && { query }),
      })
      return
    }
    if (action === 'browser.forms.fill' || action === 'browser.input.clear') {
      const target = search(state, bindings.field)
      const intent = state.fields.find(f => f.ref === target.ref)
      if (policy.kind !== 'fill' && (!intent || !!intent.keyboard !== (bindings.mode === 'keyboard'))) refuse()
      if (intent?.keyboard)
        network.watchInput(policy.kind === 'search' || policy.kind === 'empty' ? query : undefined, policy.fieldName)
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
        !(await doc.perform(state, { kind: 'matches', ref: target.ref, query }))
      )
        refuse()
      if (action === 'browser.assertions.value') return
      const form = state.fields.find(item => item.ref === field?.ref)
      if (!form || !!form.keyboard !== (bindings.mode === 'keyboard')) refuse()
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
    if (action === 'browser.text.assertion.assert.element.equals.text')
      signal(state, detailRoute && !opened ? bindings.link : bindings.result)
    if (action === 'browser.element.state.assertion.assert.element.enabled') {
      if (policy.kind === 'inspect') signal(state, bindings.result)
      else search(state, bindings.usable)
    }
  }
  async function after(index: number) {
    // Match the design observation's stability window. Let debounced input
    // handlers finish while the original document is still guarded.
    if (bindings.mode === 'keyboard' && operations[index] === 'browser.forms.fill')
      await new Promise(resolve => setTimeout(resolve, 300))
    await network.settle()
    if (index !== next - 1 || !network.ready) refuse()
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
      policy = reviewed
      bindings = reviewed.bindings
      expected = reviewed.expected
      query = reviewed.query!
    }
  }
  // Driver messages may contain network URLs, selector strings, query values and page text.
  return {
    before: (index: number) => before(index).catch(refuse),
    after: (index: number) => after(index).catch(refuse),
    complete: () => {
      if (network.blocked || next !== operations.length || policy !== reviewed) refuse()
    },
  }
}
