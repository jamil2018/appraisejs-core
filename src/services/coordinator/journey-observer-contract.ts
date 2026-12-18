import type { ObserverNode } from '../../../packages/cucumber-runtime/src/verified-document'
import { z } from 'zod'

const route = z
  .string()
  .max(1024)
  .regex(/^\/(?!\/)[a-zA-Z0-9._~/-]*$/)
  .refine(value => new URL(value, 'https://local.invalid').pathname === value)
const key = z.string().min(1).max(256)
export const observerScopeSchema = z.object({
  journeyId: key,
  targetProjectId: key,
  environmentId: key,
  scopeHash: key,
  origin: z
    .string()
    .max(2048)
    .refine(value => {
      const url = URL.parse(value)
      return url && ['http:', 'https:'].includes(url.protocol) && url.origin === value
    }),
  routes: z.array(route).min(1).max(128),
  allowSearch: z.boolean(),
  loadResources: z.literal(true).optional(),
})

// Public, approved fixture literals only. Never promote arbitrary page text, user input or a URL to a safe label.
export const observerProbeSchema = z.object({
  id: key,
  interactionApproved: z.literal(true).optional(),
  kind: z.enum(['activate', 'type', 'inspect', 'fill', 'search', 'empty', 'blank', 'detail']),
  route,
  region: z.enum(['header', 'main']).optional(),
  targetRole: z.enum(['searchbox', 'textbox', 'link', 'button', 'heading', 'status']).optional(),
  fieldName: z.string().min(1).max(120).optional(),
  pressEnter: z.literal(true).optional(),
  live: z.literal(true).optional(),
  initialQuery: z.string().min(1).max(80).optional(),
  retainQuery: z.literal(true).optional(),
  query: z.string().max(80).optional(),
  expected: z.string().trim().max(128).optional(),
  detailRoute: route.optional(),
})

export type ObserverScope = z.infer<typeof observerScopeSchema>
export type ObserverProbe = z.infer<typeof observerProbeSchema>
export type { ObserverNode }
export type ObserverObservation = {
  id: string
  route: string
  generation: number
  capturedAt: string
  complete: boolean
  visibilityOnly?: true
  signature: string
  tree: ObserverNode[]
  digest: string
  transition?: {
    beforeId: string
    action: 'activate' | 'fill' | 'submit' | 'open'
    targetRef: string
    documentChanged: boolean
    inputAccepted?: boolean
  }
}
export type ObserverEvent = {
  probeId: string
  action: 'activate' | 'navigate' | 'fill' | 'submit' | 'open'
  step: number
}
export type ObserverCheck = {
  effect?: import('../../../packages/cucumber-runtime/src/verified-navigation').PendingEffect
  probeId: string
  status: 'VERIFIED' | 'UNRESOLVED' | 'MISMATCH' | 'PERMISSION'
  reason: string
  beforeId: string | null
  afterId: string | null
  observationIds: string[]
  subject: string
  signal: string
  targetRef: string | null
  signalRef: string | null
  bindings: Partial<
    Record<
      'permission' | 'destination' | 'mode' | 'field' | 'submit' | 'link' | 'result' | 'emptyResults' | 'usable',
      string
    >
  >
}
type Hook<T> = (input: T) => Promise<void> | void
export type ObserverHooks = {
  discoverEmpty?: true
  effectGrant?: { probeId: string; digest: string }
  before: Hook<ObserverEvent>
  after: Hook<ObserverEvent>
  observe: Hook<ObserverObservation>
  check: Hook<ObserverCheck>
  cache?: Hook<'HIT' | 'MISS' | 'STALE' | 'SHARED'>
}
