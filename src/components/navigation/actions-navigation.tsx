'use client'

import { MousePointerClick } from 'lucide-react'
import Link from 'next/link'

import { projectScopedHref, type ActionDraftLink } from './project-navigation-helpers'

export default function ActionsNavigation({
  drafts = [],
  linkClass,
  pathname,
  projectId,
  onNavigate,
}: {
  drafts?: ActionDraftLink[]
  linkClass: string
  pathname: string
  projectId?: string
  onNavigate?: () => void
}) {
  return (
    <div className="space-y-4">
      <Link
        href={projectScopedHref('/actions', projectId)}
        className={linkClass}
        aria-current={pathname === '/actions' ? 'page' : undefined}
        onClick={onNavigate}
      >
        <MousePointerClick className="size-4 shrink-0" aria-hidden="true" /> All actions
      </Link>
      {drafts.length > 0 && (
        <section aria-labelledby="action-drafts-navigation-heading">
          <h2
            id="action-drafts-navigation-heading"
            className="mb-1 px-2.5 text-[13px] font-medium text-muted-foreground"
          >
            Your drafts
          </h2>
          <div className="space-y-px">
            {drafts.map(draft => (
              <Link
                key={draft.id}
                href={projectScopedHref(`/actions/drafts/${draft.id}`, projectId)}
                prefetch={false}
                className={linkClass}
                title={draft.title}
                aria-current={pathname === `/actions/drafts/${draft.id}` ? 'page' : undefined}
                onClick={onNavigate}
              >
                <span className="min-w-0 truncate">{draft.title}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
