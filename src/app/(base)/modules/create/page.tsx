import { redirect } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { authoringReturnTo } from '@/lib/authoring-location'

// Keep saved editor handoffs and bookmarks working without a separate creation screen.
export default async function CreateModule({
  searchParams,
}: {
  searchParams: Promise<{ back?: string; fromChat?: string; offer?: string }>
}) {
  const [project, query] = await Promise.all([requireActiveProjectForMutation(), searchParams])
  const params = new URLSearchParams({ project: project.id, create: 'module' })
  const back = authoringReturnTo(query.back, project.id)
  if (back) params.set('back', back)
  if (query.fromChat) params.set('fromChat', query.fromChat)
  if (query.offer) params.set('offer', query.offer)
  redirect('/modules?' + params)
}
