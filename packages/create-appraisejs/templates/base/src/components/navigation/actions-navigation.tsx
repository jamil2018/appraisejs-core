'use client'

import { MousePointerClick, Plus } from 'lucide-react'
import Link from 'next/link'

import { projectScopedHref, type ActionDraftLink } from './project-navigation-helpers'

const links = [
  { href: '/actions', label: 'All actions', Icon: MousePointerClick },
  { href: '/actions/create', label: 'Create action', Icon: Plus },
]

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
      <div className="space-y-px">
        {links.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={projectScopedHref(href, projectId)}
            className={linkClass}
            aria-current={pathname === href ? 'page' : undefined}
            onClick={onNavigate}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
          </Link>
        ))}
      </div>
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
