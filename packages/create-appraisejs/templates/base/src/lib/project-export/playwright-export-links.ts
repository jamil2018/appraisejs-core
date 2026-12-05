import { withProjectScope } from '@/lib/project-scope'

export const playwrightExportPath = '/collaboration/export-ci'
const setupPath = playwrightExportPath + '/setup'

export function playwrightSetupReviewHref(projectId: string, exportFingerprint: string, checkoutFingerprint?: string) {
  const query = new URLSearchParams({ export: exportFingerprint })
  if (checkoutFingerprint !== undefined) query.set('review', checkoutFingerprint)
  return withProjectScope(setupPath + '?' + query, projectId)
}

export function redirectLegacyPlaywrightSetup(query: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams()
  for (const key of ['project', 'export', 'review']) {
    const value = query[key]
    if (typeof value === 'string') params.append(key, value)
    else if (Array.isArray(value)) for (const entry of value) params.append(key, entry)
  }
  return params.size ? setupPath + '?' + params : setupPath
}
