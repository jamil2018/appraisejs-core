import { redirect } from 'next/navigation'

import { requireActiveProject } from '@/lib/active-project'
import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'
import { withProjectScope } from '@/lib/project-scope'

export const metadata = { title: 'Playwright export' }

export default async function LegacyPlaywrightExport({
  searchParams,
}: {
  searchParams: Promise<{ project?: string }>
}) {
  const { project } = await searchParams
  const scope = await requireActiveProject(typeof project === 'string' ? project : undefined)
  redirect(withProjectScope(playwrightExportPath, scope.id))
}
