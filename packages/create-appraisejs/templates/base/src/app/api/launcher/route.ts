// Only the guarded local startup path supplies a workspace binding. No database,
// coordinator or provider initialization on the readiness path.
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

export function HEAD() {
  const workspace = process.env.APPRAISE_LAUNCH_WORKSPACE
  if (!workspace) return new Response(null, { status: 503, headers })
  return new Response(null, { status: 204, headers: { ...headers, 'X-Appraise-Workspace': workspace } })
}

export function GET(request: Request) {
  // Check again at browser handoff in case another hub took the port.
  const expected = new URL(request.url).searchParams.get('workspace')
  if (!expected || expected !== process.env.APPRAISE_LAUNCH_WORKSPACE) {
    return new Response('Wrong AppraiseJS workspace. Close this tab and retry the original shortcut.', {
      status: 409,
      headers,
    })
  }
  return new Response(null, { status: 303, headers: { ...headers, Location: '/' } })
}
