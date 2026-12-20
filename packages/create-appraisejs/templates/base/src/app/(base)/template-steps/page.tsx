import { permanentRedirect } from 'next/navigation'
import { withProjectScope } from '@/lib/project-scope'

export default async function LegacyTemplateStepsPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string | string[] }>
}) {
  const project = (await searchParams).project
  permanentRedirect(
    typeof project === 'string' && project ? withProjectScope('/step-definitions', project) : '/step-definitions',
  )
}
