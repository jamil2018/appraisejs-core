export type SearchVariant =
  'MATCH' | 'CASE_VARIANT' | 'PREFIX' | 'FIRST_CHARACTER' | 'NO_MATCH' | 'PUNCTUATION' | 'LONG_TERM'
export function deriveTerm(key: SearchVariant, term: string) {
  const chars = Array.from(term.trim())
  switch (key) {
    case 'CASE_VARIANT':
      return Array.from(term, letter =>
        letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase(),
      ).join('')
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
