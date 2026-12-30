import { evaluateLocalRequestBoundary } from '@/lib/local-request-boundary'

/** True when one of AppraiseJS's own pages posted this. */
export function isFromOwnPage(request: Request) {
  const origin = request.headers.get('origin')
  // Next may normalize its internal URL to localhost even when the browser uses 127.0.0.1.
  const boundary = evaluateLocalRequestBoundary({
    method: 'POST',
    host: request.headers.get('host') ?? new URL(request.url).host,
    origin,
    forwardedFor: request.headers.get('x-forwarded-for'),
  })
  return Boolean(origin) && boundary.allowed
}

/** The status to refuse a request with, unless one of AppraiseJS's own pages posted JSON. */
export function refusePageRequest(request: Request): 403 | 415 | null {
  if (!isFromOwnPage(request)) return 403
  return request.headers.get('content-type')?.split(';')[0]?.trim() === 'application/json' ? null : 415
}
