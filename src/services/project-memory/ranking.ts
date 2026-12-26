import type { Entry } from './types'

function normalized(text: string) {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
}
function terms(value: string) {
  return normalized(value.replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2'))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(t => t.length > 1)
}
function form(word: string) {
  if (word.length > 5 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
  if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1)
  return word
}
function forms(label: string) {
  const parts = terms(label)
  const variants = new Set(parts.map(form))
  if (parts.length >= 3 && parts.length <= 6) variants.add(parts.map(t => t[0]).join(''))
  return variants
}
function similarity(label: string, query: string, keys: string[]) {
  if (!label) return 0
  if (normalized(label) === query) return 10
  const variants = forms(label)
  const matched = keys.filter(key => variants.has(key)).length
  if (!matched) return 0
  return matched / keys.length + matched / (variants.size + keys.length)
}
function score(entry: Entry, query: string, keys: string[]) {
  if (entry.id === query) return 100
  const labels = [entry.subject, entry.property, entry.alias?.subject, entry.alias?.property]
  const best = Math.max(...labels.map(label => similarity(label ?? '', query, keys)))
  const combined = [...labels, entry.value].join(' ')
  const partial = [entry.route, entry.value, ...labels].some(t => t && normalized(t).includes(query))
  if (!partial && keys.length > 1) {
    const all = new Set([...labels, entry.value].flatMap(label => [...forms(label ?? '')]))
    if (keys.filter(k => all.has(k)).length < 2) return 0
  }
  return (partial ? 2 : 0) + 3 * best + similarity(combined, query, keys)
}

// Caller has already selected eligible scope. Ranking never checks a box,
// approves a match or expands provider access. Stable ties retain source order.
export function rankMemory(entries: Entry[], input: string, onlyMatches = false) {
  const query = normalized(input).slice(0, 800)
  if (!query) return entries
  const keys = Array.from(new Set(terms(query).map(form))).slice(0, 40)
  return entries
    .map(entry => ({ entry, score: score(entry, query, keys) }))
    .filter(item => !onlyMatches || item.score > 0 || item.entry.id.startsWith(query))
    .sort((a, b) => b.score - a.score)
    .map(item => item.entry)
}

// The read tool receives only the selected projection. Resolve whole terms
// and initialisms in its subject/property fields. No fuzzy substring fallback.
export function relatedSubjects(selected: Entry[], subject: string) {
  const keys = terms(subject).map(form)
  if (!keys.length) return []
  return selected.filter(e => {
    const names = forms(e.subject)
    const fields = forms(e.property)
    return keys.some(k => names.has(k)) && keys.every(k => names.has(k) || fields.has(k))
  })
}
