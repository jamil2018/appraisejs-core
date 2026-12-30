'use client'

import { MessageSquare, Route } from 'lucide-react'
import Link from 'next/link'

import { withProjectScope } from '@/lib/project-scope'

import { useTransferComposerDraft } from './composer-draft'

const modes = [
  { label: 'Chat', href: '/conversations/new', Icon: MessageSquare },
  { label: 'Journey', href: '/quality-journeys/new', Icon: Route },
] as const

export function ComposerModeSwitch({
  current,
  projectId,
}: {
  current: (typeof modes)[number]['label']
  projectId: string
}) {
  const transfer = useTransferComposerDraft()
  return (
    <nav
      aria-label="Composer mode"
      className="mx-auto mb-auto grid shrink-0 grid-cols-2 rounded-full border border-border bg-muted/60 p-1"
    >
      {modes.map(({ label, href, Icon }) => (
        <Link
          key={label}
          href={withProjectScope(href, projectId)}
          onNavigate={event => {
            if (current === label) event.preventDefault()
            else transfer?.(projectId, label)
          }}
          aria-current={current === label ? 'page' : undefined}
          className="app-focus flex min-h-9 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-sm [&[aria-current]_svg]:text-primary"
        >
          <Icon aria-hidden="true" className="size-4" />
          {label}
        </Link>
      ))}
    </nav>
  )
}
