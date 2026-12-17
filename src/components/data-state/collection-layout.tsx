import { Inbox } from 'lucide-react'
import type { ReactNode } from 'react'

import PageHeader from '@/components/typography/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia } from '@/components/ui/empty'
import type { ActionResponse } from '@/types/form/actionHandler'

export function CollectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <PageHeader>{title}</PageHeader>
      {children}
    </header>
  )
}

export function CollectionEmpty({
  title,
  description,
  icon = <Inbox />,
  children,
  role,
}: {
  title: string
  description?: string
  icon?: ReactNode
  children?: ReactNode
  role?: 'status'
}) {
  return (
    <Empty className="rounded-xl border border-border">
      <EmptyHeader role={role} className="w-full [overflow-wrap:anywhere]">
        <EmptyMedia variant="icon" aria-hidden="true">
          {icon}
        </EmptyMedia>
        <h2 className="text-lg font-medium tracking-tight">{title}</h2>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  )
}

export function collectionLoadError({ error, message, success }: ActionResponse) {
  return error || (success === false ? (message ?? 'Try refreshing this page.') : undefined)
}

export function CollectionResults({
  emptyTitle,
  errorTitle,
  error,
  children,
}: {
  emptyTitle: string
  errorTitle: string
  error?: string
  children: ReactNode
}) {
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{errorTitle}</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }

  return children ?? <CollectionEmpty title={emptyTitle} />
}
