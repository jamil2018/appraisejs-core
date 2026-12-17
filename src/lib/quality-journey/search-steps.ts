import type { DesignProbe } from './designer'

type Step = [action: string, expected: string]

export function visitorStep(route: string): Step {
  return [`Open ${route} as a visitor`, `The browser reaches ${route}.`]
}

// The operations and the coverage verifier must describe the same transitions.
export function searchSteps(probe: DesignProbe): Step[] {
  const label = probe.region === 'header' ? 'header search' : 'page search'
  const steps: Step[] = [
    probe.kind === 'blank'
      ? [`Clear the ${label} field`, 'The search field is empty.']
      : [
          `Focus the ${label} field and type “${probe.query}”`,
          `The visible field contains “${probe.query}” without signing in.`,
        ],
  ]
  if (probe.kind === 'fill') return steps
  const text = probe.expected
  let expected = `“${text}” is visible.`
  if (probe.kind === 'empty') expected = `“${text}” is visible and no unrelated results appear.`
  if (probe.kind === 'blank') expected = `“${text}” is visible and the field remains usable.`
  if (probe.retainQuery) expected = expected.slice(0, -1) + ' and the query remains visible.'
  steps.push([
    probe.kind === 'blank'
      ? 'Submit the blank search'
      : probe.pressEnter
        ? 'Submit the search with Enter'
        : 'Submit the search',
    expected,
  ])
  if (probe.kind === 'detail')
    steps.push([`Open “${text}”`, `The detail page at ${probe.detailRoute} shows “${text}”.`])
  return steps
}
