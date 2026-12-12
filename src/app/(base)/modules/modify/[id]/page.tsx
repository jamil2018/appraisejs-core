import { redirect } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { authoringReturnTo } from '@/lib/authoring-location'

export default async function ModifyModule({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ back?: string }>
}) {
  const [project, { id }, query] = await Promise.all([requireActiveProjectForMutation(), params, searchParams])
  const paramsForList = new URLSearchParams({ project: project.id, edit: id })
  const back = authoringReturnTo(query.back, project.id)
  if (back) paramsForList.set('back', back)
  redirect('/modules?' + paramsForList)
}
