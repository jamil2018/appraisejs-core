import { searchCases } from './behavior-cases'
import type { DesignProbe } from './designer'

type Step = [action: string, expected: string]

export function visitorStep(route: string): Step {
  return [`Open ${route} as a visitor`, `The browser reaches ${route}.`]
}

export function queryDescription(probe: DesignProbe) {
  const rule = probe.dataRule
  if (!rule) return '“' + probe.query + '”'
  return dataQueryDescription(rule)
}
export function dataQueryDescription(
  rule: Pick<NonNullable<DesignProbe['dataRule']>, 'variant' | 'first' | 'articlesOnly' | 'different'>,
) {
  const record =
    (rule.different ? 'a different visible public ' : rule.first ? 'the first visible public ' : 'a visible public ') +
    (rule.articlesOnly ? 'article title' : 'record name')
  return {
    MATCH: record,
    WORD: 'the longest word in ' + record,
    WORD_PAIR: 'the longest word and its adjacent word in ' + record,
    WORD_SPACE: 'the longest word in ' + record + ' followed by a space',
    DEHYPHENATED: record + ' with hyphens replaced by spaces',
    CASE_VARIANT: record + ' with changed case',
    PREFIX: 'the first half of ' + record,
    FIRST_CHARACTER: 'the first character of ' + record,
    BODY_WORD: 'a word from the body associated with ' + record,
    NO_MATCH: 'a generated term absent from the current sample',
    PUNCTUATION: 'a generated nonmatching term followed by ?!',
    LONG_TERM: 'an 80-character variant of a generated nonmatching term',
  }[rule.variant]
}

export const dynamicSearchPhrases = new Set(
  [...searchCases, 'BODY_WORD' as const].flatMap(variant =>
    [true, false].flatMap(first =>
      [true, false].flatMap(articlesOnly =>
        [true, false].map(different =>
          dataQueryDescription({ variant, first, articlesOnly, ...(different && { different: true }) }),
        ),
      ),
    ),
  ),
)
export const filterRecord = dataQueryDescription({ variant: 'MATCH', first: true, articlesOnly: false })

// The operations and the coverage verifier must describe the same transitions.
export function searchSteps(probe: DesignProbe): Step[] {
  const label = probe.region === 'header' ? 'header search' : 'page search'
  const steps: Step[] = []
  if (probe.initialQuery) {
    const record = probe.dataRule?.articlesOnly ? 'article title' : 'record name'
    steps.push([
      `Focus the ${label} field and type the first visible public ${record}${probe.dataRule?.setup === 'TYPO' ? ' with a typo before correcting it' : ' before replacing it'}`,
      'The first value is visible in the search field before the next value is entered.',
    ])
  }
  steps.push(
    probe.kind === 'blank'
      ? [`Clear the ${label} field`, 'The search field is empty.']
      : [
          `Focus the ${label} field and type ${queryDescription(probe)}`,
          probe.dataRule
            ? 'The field contains the value derived for this run without signing in.'
            : `The visible field contains “${probe.query}” without signing in.`,
        ],
  )
  if (probe.kind === 'fill') return steps
  const text = probe.expected
  let expected = `“${text}” is visible.`
  if (probe.kind === 'search' && probe.dataRule) expected = 'The selected public record appears in the results.'
  if (probe.kind === 'empty') expected = `“${text}” is visible and no unrelated results appear.`
  if (probe.kind === 'blank') expected = `“${text}” is visible and the field remains usable.`
  if (probe.retainQuery) expected = expected.slice(0, -1) + ' and the query remains visible.'
  steps.push([
    probe.live
      ? 'Observe the live search results'
      : probe.kind === 'blank'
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
