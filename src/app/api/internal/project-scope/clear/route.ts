import { type NextRequest, NextResponse } from 'next/server'

import { ACTIVE_PROJECT_COOKIE } from '@/lib/project-scope'

function safeReturnTo(value: string | null) {
  if (!value?.startsWith('/') || /[\\\u0000-\u001f]/.test(value) || value.startsWith('//')) return '/'
  const { pathname, search, hash } = new URL(value, 'http://localhost')
  return pathname.startsWith('//') ? '/' : pathname + search + hash
}

export function GET(request: NextRequest) {
  // Next can canonicalize the request origin to localhost even for a numeric loopback host.
  const response = new NextResponse(null, {
    status: 307,
    headers: { Location: safeReturnTo(request.nextUrl.searchParams.get('returnTo')) },
  })
  response.cookies.delete(ACTIVE_PROJECT_COOKIE)
  return response
}
