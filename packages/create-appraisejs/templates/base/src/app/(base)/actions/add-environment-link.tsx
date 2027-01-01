import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { withProjectScope } from '@/lib/project-scope'

export function AddEnvironmentLink() {
  const projectId = useSearchParams().get('project')
  return (
    <Link
      className="font-medium text-foreground underline"
      href={projectId ? withProjectScope('/environments', projectId) : '/environments'}
    >
      Add an environment
    </Link>
  )
}
