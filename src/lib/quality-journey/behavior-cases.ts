export const behaviorTypes = ['CORE', 'ALTERNATE', 'NEGATIVE', 'BOUNDARY', 'STATE', 'RECOVERY'] as const
export const searchCases = [
  'MATCH',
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
export function searchTerm(key: SearchCase, term: string) {
  const chars = Array.from(term.trim())
  switch (key) {
    case 'CASE_VARIANT':
      return term === term.toUpperCase() ? term.toLowerCase() : term.toUpperCase()
    case 'PREFIX':
      return chars
        .slice(0, Math.max(2, Math.ceil(chars.length / 2)))
        .join('')
        .trim()
    case 'FIRST_CHARACTER':
      return chars[0] ?? ''
    case 'PUNCTUATION':
      return term + '?!'
    case 'LONG_TERM':
      return (term + ' ' + 'sample '.repeat(12)).slice(0, 79) + 'x'
    default:
      return term
  }
}
