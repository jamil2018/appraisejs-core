import { redirect } from 'next/navigation'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

export default async function LegacyEnvironmentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ project?: string }>
}) {
  const project = await requireActiveProject((await searchParams)?.project)
  redirect(withProjectScope('/settings/environments', project.id))
}
