import { z } from 'zod'

export const landDigest = z.string().regex(/^[a-f0-9]{64}$/)
export const landAttempt = z.guid()
export const landSelection = z.enum(['base', 'feature'])
export type LandSelection = z.infer<typeof landSelection>

export const contextualFeedback = z.string().trim().min(1).max(160)
export function requestedLabel(feedback: string): LandSelection | undefined {
  const normalized = feedback.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').replace(/[.!]$/, '')
  const match =
    /^(?:(?:please )?(?:use|keep|choose|prefer) (?:the )?)?(base|feature)(?: branch(?:'s)?)? (?:label|name|title)$/.exec(
      normalized,
    )
  return match?.[1] === 'base' || match?.[1] === 'feature' ? match[1] : undefined
}
