export const behaviorTypes = ['CORE', 'ALTERNATE', 'NEGATIVE', 'BOUNDARY', 'STATE', 'RECOVERY'] as const
export const searchCases = [
  'MATCH',
  'WORD',
  'WORD_PAIR',
  'WORD_SPACE',
  'DEHYPHENATED',
  'NO_MATCH',
  'CASE_VARIANT',
  'PREFIX',
  'FIRST_CHARACTER',
  'PUNCTUATION',
  'LONG_TERM',
] as const
export type SearchCase = (typeof searchCases)[number]
export function exampleKind(key: SearchCase): 'match' | 'empty' {
  return key === 'NO_MATCH' || key === 'PUNCTUATION' || key === 'LONG_TERM' ? 'empty' : 'match'
}

// Apply only the approved variants to the selected public example. The agent
// cannot add arbitrary input strings or select a URL through a charter.
export { deriveTerm as searchTerm } from '../../../packages/cucumber-runtime/src/search-terms'
