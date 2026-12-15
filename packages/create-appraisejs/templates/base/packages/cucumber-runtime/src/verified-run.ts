import type { Page } from 'playwright'
import { guardVerifiedPage } from './verified-navigation.ts'
import { observerDocument, type Sample } from './verified-document.ts'

/** Supplied by the hashed support module after the preparation and target bindings are checked. */
export type VerifiedRun = {
  loadResources?: boolean
  caseId: string
  origin: string
  route: string
  detailRoute?: string
  kind: 'inspect' | 'fill' | 'search' | 'detail' | 'empty' | 'blank'
  region?: 'main' | 'header'
  expected?: string
  query?: string
  bindings: Partial<Record<'field' | 'submit' | 'link' | 'result' | 'emptyResults' | 'usable', string>>
  operations: string[]
}

function refuse(): never {
  throw new Error('The approved anonymous browser scope or page state changed. Review the affected Journey check.')
}

export async function guardVerifiedRun(page: Page, policy: VerifiedRun) {
  const { origin, route, detailRoute, operations, bindings, expected, query = '', region = 'main' } = policy
  const routes = detailRoute ? [route, detailRoute] : [route]
  const scope = { origin, routes, loadResources: policy.loadResources, allowSearch: policy.kind !== 'inspect' }
  const network = await guardVerifiedPage(page, scope)
  const session = await page.context().newCDPSession(page)
  const doc = await observerDocument(session, expected ? [expected] : [], routes)
  let next = 0
  let field: { ref: string; documentId: string } | undefined
  let submitted: Sample | undefined
  let opened = false

  async function sample() {
    if (!network.ready) refuse()
    const state = await doc.read()
    if (!network.ready || !state.complete || state.access) refuse()
    return state
  }
  function search(state: Sample, selector: string | undefined) {
    const fields = state.tree.filter(n => n.role === 'searchbox' && n.region === region)
    const target = fields[0]
    if (fields.length !== 1 || !target?.enabled || !selector || target.locator !== selector) refuse()
    return target
  }
  function signal(state: Sample, selector: string | undefined) {
    const results = state.tree.filter(n => n.name === expected && n.locator === selector && n.enabled)
    if (!expected || !selector || results.length !== 1) refuse()
    const target = results[0]
    if (
      state.tree.filter(n => n.name === expected && n.region === target.region && n.role === target.role).length !== 1
    )
      refuse()
    if (
      submitted &&
      submitted.documentId === state.documentId &&
      submitted.tree.some(n => n.name === expected && n.region === target.region && n.role === target.role)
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
    if (action === 'browser.forms.fill' || action === 'browser.input.clear') {
      const target = search(state, bindings.field)
      field = { ref: target.ref, documentId: state.documentId }
    }
    if (
      action === 'browser.assertions.value' ||
      action === 'browser.mouse.click' ||
      action === 'browser.keyboard.press.key.on.element'
    ) {
      if (submitted) {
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
      if (!form) refuse()
      if (action === 'browser.mouse.click') {
        if (
          !bindings.submit ||
          !form.submit ||
          !state.tree.some(node => node.ref === form.submit && node.locator === bindings.submit && node.enabled)
        )
          refuse()
      } else if (form.submit || bindings.submit) refuse()
      submitted = state
      network.allow(route, form.name ? { name: form.name, value: query } : undefined)
      return
    }
    if (action === 'browser.text.assertion.assert.element.equals.text')
      signal(state, detailRoute && !opened ? bindings.link : bindings.result)
    if (action === 'browser.element.state.assertion.assert.element.enabled') search(state, bindings.usable)
  }
  async function after(index: number) {
    await network.settle()
    if (index !== next - 1 || !network.ready) refuse()
    network.disarm()
    if (next !== operations.length) return
    const state = await sample()
    if ((detailRoute && !opened) || new URL(page.url()).pathname !== (detailRoute ?? route)) refuse()
    if (policy.kind === 'fill') return
    if (policy.kind !== 'inspect' && !submitted) refuse()
    const target = signal(state, bindings.result)
    if (policy.kind === 'empty' && (state.matches || state.hiddenMatches || !state.emptySignals.includes(target.ref)))
      refuse()
    if (policy.kind === 'blank') search(state, bindings.usable)
  }
  // Driver messages may contain network URLs, selector strings, query values and page text.
  return {
    before: (index: number) => before(index).catch(refuse),
    after: (index: number) => after(index).catch(refuse),
    complete: () => {
      if (network.blocked || next !== operations.length) refuse()
    },
  }
}
