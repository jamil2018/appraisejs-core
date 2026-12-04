import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

export const landDigest = z.string().regex(/^[a-f0-9]{64}$/)
export const landAttempt = z.string().uuid()
export const landSelection = z.enum(['base', 'feature'])
const explicitFeedback = z.string().trim().min(1).max(160)
const envelope = z.object({
  protocol: z.literal('land-label-review/v1'),
  scope: landDigest,
  previous: landDigest.nullable(),
  attempt: landAttempt,
})

const landAgentInputSchema = envelope
  .extend({
    recordKind: z.enum(['test-case', 'locator']),
    feedback: explicitFeedback.nullable(),
    allowedChoice: landSelection,
  })
  .strict()

const landAgentReplySchema = envelope
  .extend({
    choice: landSelection,
  })
  .strict()
export type LandAgentInput = z.infer<typeof landAgentInputSchema>
export type LandAgent = (input: LandAgentInput, signal: AbortSignal) => Promise<unknown>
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

export async function reviewLabelResponse(input: LandAgentInput, provider: LandAgent, signal: AbortSignal) {
  signal.throwIfAborted()
  const expected = landAgentInputSchema.parse(input)
  const result = landAgentReplySchema.safeParse(await provider(Object.freeze(expected), signal))
  signal.throwIfAborted()
  if (
    !result.success ||
    result.data.scope !== expected.scope ||
    result.data.previous !== expected.previous ||
    result.data.attempt !== expected.attempt ||
    result.data.choice !== expected.allowedChoice
  )
    return null
  return result.data.choice
}

export function syntheticLandAgent(mode: string | undefined): LandAgent | null {
  if (!mode || !['ready', 'slow', 'wrong-scope', 'malformed', 'stale-output'].includes(mode)) return null
  return async (input, signal) => {
    if (mode === 'slow' && input.previous) await delay(2200, undefined, { signal })
    const reply = {
      protocol: input.protocol,
      scope: input.scope,
      previous: input.previous,
      attempt: input.attempt,
      choice: input.allowedChoice,
    }
    if (mode === 'wrong-scope') return { ...reply, scope: 'b'.repeat(64) }
    if (mode === 'stale-output') return { ...reply, previous: 'c'.repeat(64) }
    if (mode === 'malformed') return { ...reply, patch: { file: 'unexpected.json' } }
    return reply
  }
}
