import { createHash } from 'node:crypto'
import { isChatGptReplyModel } from '@/lib/conversation/reply-selection-models'
import { analysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { managedWorkerModelSchema } from '@/lib/quality-journey/managed-worker-preferences'
import { z } from 'zod'
import type { Claim } from './types'

export const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
export const identity = (claim: Claim) =>
  digest(claim.environmentId, claim.route, normalize(claim.subject), normalize(claim.property))

// No links, form contents, tokens, assignments of credentials, or contact details.
export function publicText(value: string) {
  const text = value.normalize('NFKC')
  return !/[\p{Cc}\p{Cf}<>@]|:\/\/|[a-z0-9_+-]{32,}|\b(?:bearer|sk-|ghp_|AKIA|eyJ)|(?:pass(?:word|code)?|token|secret|api[_ -]?key|authorization|cookie|credential|session)\s*(?:[:=]|is\b)/iu.test(
    text,
  )
}
const brief = (max: number) => z.string().trim().min(1).max(max).refine(publicText)
const id = z.string().min(1).max(180)
export const contextSchema = z
  .object({ projectId: id, conversationId: id.optional(), journeyId: id.optional() })
  .strict()
export const routeSchema = z
  .string()
  .max(120)
  .refine(
    s =>
      !s ||
      (/^\/(?!\/)[a-zA-Z0-9.\-_/]*$/.test(s) &&
        !s.split('/').some(part => ['.', '..'].includes(part)) &&
        publicText(s)),
  )
const scope = { environmentId: z.string().max(128), route: routeSchema }
export const decisionSchema = z
  .object({
    ...scope,
    subject: brief(64),
    property: brief(64).refine(
      value => !/(?:password|secret|token|api key|authorization|cookie|credential|passcode)$/iu.test(value),
    ),
    value: brief(180),
    sourceId: z.string().max(180),
    kind: z.enum(['ASSERTION', 'INFERENCE']),
    predecessor: z.string().max(64),
    confirm: z.boolean(),
    binding: id,
  })
  .strict()
export const requestSchema = z
  .object({
    ...scope,
    question: brief(800),
    messageId: id.optional(),
    model: managedWorkerModelSchema.refine(isChatGptReplyModel).optional(),
    planning: z
      .object({ objective: z.string().trim().max(1200), browserGrant: analysisBrowserGrant })
      .strict()
      .optional(),
    binding: id,
    ids: z
      .array(id)
      .max(6)
      .refine(ids => new Set(ids).size === ids.length),
  })
  .strict()
