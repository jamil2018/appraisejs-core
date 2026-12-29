import { permanentRedirect } from 'next/navigation'

import { withProjectScope } from '@/lib/project-scope'

export default async function LegacyTemplateStepsPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string | string[] }>
}) {
  const { project } = await searchParams
  const library = '/step-definitions'
  permanentRedirect(typeof project === 'string' && project ? withProjectScope(library, project) : library)
}
