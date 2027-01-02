import { type NextRequest, NextResponse } from 'next/server'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { beginGithub, continueGithub, githubPath } from '@/services/automation-repository/github-flow'
import { ServiceError } from '@/services/shared/errors'

const cookie = 'appraise-github-flow'
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
function localOrigin(request: NextRequest) {
  const host = request.headers.get('host')
  if (!host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) return null
  return request.nextUrl.protocol + '//' + host
}
export async function POST(request: NextRequest) {
  const origin = localOrigin(request)
  if (!origin || request.headers.get('origin') !== origin) return new Response(null, { status: 403 })
  try {
    const project = request.nextUrl.searchParams.get('project')
    if (!project || (await requireActiveProjectForMutation(project)).id !== project)
      return new Response(null, { status: 403 })
    const result = await beginGithub(
      project,
      origin,
      request.nextUrl.searchParams.get('manage') === '1',
      request.nextUrl.searchParams.get('mode') === 'signin',
    )
    if ('account' in result) return NextResponse.json({ account: result.account }, { headers })
    const { browser, ...data } = result
    const response = NextResponse.json(data, { headers })
    response.cookies.set(cookie, browser, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https:'),
      path: githubPath,
      maxAge: 900,
    })
    return response
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof ServiceError ? error.message : 'Could not start GitHub setup. Try again.' },
      { status: 400, headers },
    )
  }
}
export async function GET(request: NextRequest) {
  const origin = localOrigin(request)
  if (!origin) return new Response(null, { status: 403 })
  const next = await continueGithub(request.nextUrl.searchParams, request.cookies.get(cookie)?.value, origin)
  if (!next)
    return new Response('This GitHub connection request expired. Return to Repository and start again.', {
      status: 400,
      headers,
    })
  const response = NextResponse.redirect(next, { status: 303, headers })
  if (next.startsWith(origin + '/')) response.cookies.set(cookie, '', { path: githubPath, maxAge: 0 })
  return response
}
