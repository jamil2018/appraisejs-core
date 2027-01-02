import type { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { readActiveProjectCookie } from '@/lib/active-project'
import { APPRAISE_REQUEST_TARGET_HEADER, withProjectScope } from '@/lib/project-scope'
import { resolveActiveProject } from '@/services/target-project/target-project-service'

export const metadata: Metadata = { title: { absolute: 'Page not found | AppraiseJS' } }

export default async function NotFound() {
  const [requestHeaders, cookieProjectId] = await Promise.all([headers(), readActiveProjectCookie()])
  const requestTarget = requestHeaders.get(APPRAISE_REQUEST_TARGET_HEADER) ?? '/'
  const urlProjectId = new URL(requestTarget, 'http://appraise.local').searchParams.get('project')
  const project = await resolveActiveProject({ urlProjectId, cookieProjectId })
  return (
    <section
      aria-labelledby="not-found-title"
      className="mx-auto grid min-h-[65dvh] max-w-lg content-center gap-4 px-1 text-foreground"
    >
      <p className="text-sm font-medium text-muted-foreground">404</p>
      <h1 id="not-found-title" className="text-2xl font-semibold tracking-tight">
        Page not found
      </h1>
      <p className="text-sm leading-6 text-muted-foreground">This page may have moved or the link may be incomplete.</p>
      <div className="flex flex-wrap gap-2">
        {project && (
          <Button
            nativeButton={false}
            render={<Link href={withProjectScope('/dashboard', project.id)} prefetch={false} />}
          >
            Open dashboard
          </Button>
        )}
        <Button
          variant={project ? 'outline' : 'default'}
          nativeButton={false}
          render={
            <Link
              href={project ? withProjectScope('/projects?configure=1', project.id) : '/projects'}
              prefetch={false}
            />
          }
        >
          {project ? 'Project settings' : 'Set up a project'}
        </Button>
      </div>
    </section>
  )
}
