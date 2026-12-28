import { decisionSchema, digest, normalize } from './contracts'

// A similarity hit only withholds trust for local review. It is not a claim,
// an interpretation of polarity, or permission to send either message.
function tokens(text: string): string[] {
  return (
    normalize(text)
      .replace(/\/\S*/gu, ' ')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}
function related(before: string, after: string) {
  const prior = tokens(before)
  const next = tokens(after)
  const old = prior.join(' ')
  if (!old || old === next.join(' ')) return false
  // A repeated full statement with only a short page introduction is not a change.
  if (next.length === prior.length + 1 && next[0].length < 4 && next.slice(1).join(' ') === old) return false
  const shared = new Set(next.filter(word => word.length >= 4 && prior.includes(word)))
  if (shared.size < 3) return false
  return next.some(
    (word, i) =>
      shared.has(word) && shared.has(next[i + 1]) && (' ' + old + ' ').includes(' ' + word + ' ' + next[i + 1] + ' '),
  )
}

export function possibleChange(value: string, content: string) {
  return content.split(/(?<=[.!?;])\s+/u).find(clause => !clause.includes('?') && related(value, clause))
}

type Message = { id: string; text: string }
export const reviewId = (message: Message) => digest('review', message.id, digest(message.text))

// Derive the excerpt from a still-eligible message on each local read.
// No provider-supplied replacement or copy of an unverified turn is stored.
export function recoverySource(prior: string, message?: Message) {
  if (!message) return
  const excerpt = possibleChange(prior, message.text)
  const parsed = decisionSchema.shape.value.safeParse(excerpt)
  if (parsed.success) return { sourceId: message.id, value: parsed.data }
}
