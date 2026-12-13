import { z } from 'zod'
import { evaluateLocalRequestBoundary } from '@/lib/local-request-boundary'
import { chatReadiness } from '@/services/conversation/chat-readiness'

export async function POST(request: Request) {
  const origin = request.headers.get('origin')
  const boundary = evaluateLocalRequestBoundary({
    method: 'POST',
    host: request.headers.get('host') ?? new URL(request.url).host,
    origin,
    forwardedFor: request.headers.get('x-forwarded-for'),
  })
  if (!origin || !boundary.allowed) return new Response(null, { status: 403 })
  const tab = z.string().uuid().safeParse(request.headers.get('x-appraise-tab'))
  const event = z.enum(['open', 'close', 'resume']).safeParse(request.headers.get('x-appraise-presence'))
  if (!tab.success || !event.success) return new Response(null, { status: 400 })
  await chatReadiness.presence(tab.data, event.data)
  return new Response(null, { status: 204 })
}
