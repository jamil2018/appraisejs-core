export type SearchVariant =
  | 'MATCH'
  | 'WORD'
  | 'WORD_PAIR'
  | 'WORD_SPACE'
  | 'DEHYPHENATED'
  | 'CASE_VARIANT'
  | 'PREFIX'
  | 'FIRST_CHARACTER'
  | 'NO_MATCH'
  | 'PUNCTUATION'
  | 'LONG_TERM'

function titleWords(title: string) {
  return title
    .trim()
    .split(/\s+/u)
    .map(part => part.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, ''))
    .filter(part => /\p{L}/u.test(part))
}

function longestWordIndex(words: string[]) {
  let selected = -1
  let length = 0
  for (const [index, word] of words.entries()) {
    const size = Array.from(word).length
    if (size <= length) continue
    selected = index
    length = size
  }
  return selected
}

export function deriveTerm(key: SearchVariant, term: string) {
  const chars = Array.from(term.trim())
  switch (key) {
    case 'WORD':
    case 'WORD_PAIR':
    case 'WORD_SPACE': {
      const words = titleWords(term)
      const index = longestWordIndex(words)
      if (index < 0) return ''
      const word = words[index]!
      if (key === 'WORD') return word
      if (key === 'WORD_SPACE') return word + ' '
      if (words.length < 2) return ''
      return index < words.length - 1 ? word + ' ' + words[index + 1] : words[index - 1] + ' ' + word
    }
    case 'DEHYPHENATED':
      return term.trim().replace(/[-\u2010-\u2015]+/gu, ' ')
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
