import type { VerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'

// This read-only reporter is hashed into the capsule. Never export a raw DOM value.
// A second public sample must agree with the field and visible result before attribution.
export function publicComparisonHooks(runtimeImport: string, policy?: VerifiedRun | VerifiedRun[]) {
  const live = (Array.isArray(policy) ? policy : [policy]).filter(
    p =>
      p?.live &&
      p.dataRule?.source === 'public' &&
      !p.searchSetup &&
      !p.bindings.permission &&
      (p.kind === 'empty' || p.kind === 'search') &&
      p.bindings.field &&
      p.bindings.result,
  )
  if (!live.length) return ''
  return `
const comparisonPolicies = new Map(${JSON.stringify(live)}.map(p => ['@tc_' + p.caseId, p]))
const selected = new WeakMap()
const { visibleSearchSample } = await import(new URL('./public-examples.js', ${JSON.stringify(runtimeImport)}))
const { selectPublicData } = await import(new URL('./verified-data.js', ${JSON.stringify(runtimeImport)}))
function comparisonPolicy(step) {
  const tags = step.pickle.tags.filter(tag => tag.name.startsWith('@tc_'))
  if (tags.length === 1) return comparisonPolicies.get(tags[0].name)
}
BeforeStep(async function(step) {
  const p = comparisonPolicy(step)
  if (!p || step.pickle.steps[1]?.id !== step.pickleStep.id || this.page.url() !== p.origin + p.route) return
  let session
  try {
    session = await this.context.newCDPSession(this.page)
    const rule = p.dataRule
    const {examples, absent} = await visibleSearchSample(session, rule.variant === 'BODY_WORD', rule.articlesOnly, p.kind === 'empty')
    const record = selectPublicData(rule, examples, absent)
    if (record) selected.set(this, record)
  } catch {
    // Optional evidence cannot change the outcome of an approved assertion.
  } finally {
    await session?.detach().catch(() => {})
  }
})
AfterStep(async function(step) {
  const p = comparisonPolicy(step)
  const record = selected.get(this)
  if (!p || !record || step.result?.status !== 'PASSED') return
  const index = step.pickle.steps.findIndex(s => s.id === step.pickleStep.id)
  const field = p.operations[index] === 'browser.assertions.value'
  if (!field && (index !== p.operations.length - 1 || p.operations[index] !== 'browser.text.assertion.assert.element.equals.text')) return
  const {query} = record
  const expected = record.expected ?? p.expected
  if (!expected || !query || this.page.url() !== p.origin + p.route) return
  try {
    const input = this.page.locator(p.bindings.field)
    if (await input.inputValue({timeout:500}) !== query) return
    if (!field) {
      const exact = ':text-is(' + JSON.stringify(p.expected) + '):visible'
      const selector = p.bindings.result === exact
        ? (p.region === 'header' ? ':is(header,[role=banner]) ' : '') + ':text-is(' + JSON.stringify(expected) + '):visible'
        : p.bindings.result
      const result = this.page.locator(selector)
      if (!(await result.isVisible()) || (await result.innerText({timeout:500})).trim() !== expected) return
    }
    await this.attach(JSON.stringify({
      caseId:p.caseId, index, rule:p.dataRule, region:p.region ?? 'main', query, expected,
      actual: field ? query : expected, check:field ? 'field' : p.kind === 'empty' ? 'empty' : 'suggestion'
    }), 'application/vnd.appraisejs.public-comparison.v1+json')
  } catch {
    // A missing, ambiguous or changed element provides no comparison evidence.
  }
})
`
}
