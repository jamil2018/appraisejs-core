/** The download policy is deliberately narrower than general independent browser
 * automation. Download consumers operate on bounded staged bytes from an owned
 * HTTP loopback target, not arbitrary files or remote origins. */
type Step = { operationId: string; reviewedExtension?: boolean }
type Case = { steps: Step[]; flow?: unknown; sessions?: unknown; apiClients?: unknown }
export function requiresReviewedDownloadScope(ids: readonly string[]) {
  return ids.some(id => id.startsWith('artifact.file.assert.'))
}
export function assertReviewedDownloadPlan(cases: readonly Case[]) {
  const steps = cases.flatMap(c => c.steps)
  if (!requiresReviewedDownloadScope(steps.map(s => s.operationId))) return false
  if (
    cases.some(c => c.flow || c.sessions || c.apiClients) ||
    steps.some(
      s =>
        s.reviewedExtension ||
        s.operationId.startsWith('api.') ||
        s.operationId.startsWith('browser.network.') ||
        s.operationId.includes('credential') ||
        s.operationId.includes('password') ||
        s.operationId.startsWith('browser.forms.upload'),
    )
  ) {
    throw Error(
      'Reviewed file assertions cannot mix managed download scope with unqualified API, sensitive, upload, custom or executable resource flow Actions.',
    )
  }
  return true
}
export function reviewedDownloadTarget(raw: string) {
  const target = new URL(raw)
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    !target.port ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.pathname !== '/'
  )
    throw Error(
      'Reviewed native file assertions require an explicitly selected owned HTTP IPv4 loopback origin and port.',
    )
  return target.href
}
/** This is sealed executable code (not an export-time transform). Both native
 * engines already have reviewed same-origin GET/HEAD policy implementations;
 * activate the existing policy before browser creation and refuse alternate
 * credential/network modes. */
export const reviewedDownloadRuntime = `
const downloadTarget = new URL(process.env.APPRAISE_BASE_URL||'')
if(downloadTarget.protocol!=='http:'||downloadTarget.hostname!=='127.0.0.1'||!downloadTarget.port||
 downloadTarget.username||downloadTarget.password||downloadTarget.pathname!=='/'||downloadTarget.search||downloadTarget.hash)
 throw Error('Reviewed native file assertions require owned HTTP IPv4 loopback.')
if(process.env.APPRAISE_ALLOW_CHANGES!=='true'||process.env.APPRAISE_NATIVE_POLICY&&process.env.APPRAISE_NATIVE_POLICY!=='1'||
 process.env.APPRAISE_NATIVE_ALLOW_MUTATIONS==='true'||process.env.APPRAISE_NATIVE_PERMISSION_MODE||
 process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||process.env.APPRAISE_NATIVE_HTTPS_POLICY||
 process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY)throw Error('Reviewed native file assertion policy cannot mix runtime grants.')
process.env.APPRAISE_NATIVE_POLICY='1'
`

/** Download click approval permits activation, not any upstream mutation. */
export function reviewedDownloadPlaywrightFixture(source: string) {
  const anchor = "(process.env.APPRAISE_BASE_URL, process.env.APPRAISE_ALLOW_CHANGES === 'true')"
  if (source.split(anchor).length !== 2) throw Error('Reviewed Playwright download read-only policy anchor changed.')
  return source.replace(anchor, '(process.env.APPRAISE_BASE_URL, false)')
}
