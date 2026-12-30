import { z } from 'zod'
import { isFromOwnPage } from '@/lib/local-page-request'
import { chatReadiness } from '@/services/conversation/chat-readiness'

export async function POST(request: Request) {
  if (!isFromOwnPage(request)) return new Response(null, { status: 403 })
  const tab = z.guid().safeParse(request.headers.get('x-appraise-tab'))
  const event = z.enum(['open', 'close', 'resume']).safeParse(request.headers.get('x-appraise-presence'))
  if (!tab.success || !event.success) return new Response(null, { status: 400 })
  await chatReadiness.presence(tab.data, event.data)
  return new Response(null, { status: 204 })
}
