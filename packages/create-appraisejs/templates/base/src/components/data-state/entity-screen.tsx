import type { ReactNode } from 'react'
import { Search } from 'lucide-react'

import { BackLink } from '@/components/navigation/back-link'
import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export function EntityHeader({
  title,
  context,
  description,
  back,
  children,
}: {
  title: ReactNode
  context?: string
  description?: string
  back?: { href: string; label: string }
  children?: ReactNode
}) {
  return (
    <header className="flex min-w-0 flex-col gap-3 border-b border-border/70 pb-3">
      {back && <BackLink href={back.href}>{back.label}</BackLink>}
      <div className="min-w-0">
        {context && <p className="mb-0.5 break-words text-xs font-medium text-muted-foreground">{context}</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <PageHeader className="min-w-0 [overflow-wrap:anywhere]">{title}</PageHeader>
          {children && <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>}
        </div>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
    </header>
  )
}

export const entityToolbarClass = 'flex min-w-0 flex-wrap items-center gap-2'

export function EntitySearchInput(props: React.ComponentProps<typeof Input>) {
  return (
    <div className="relative min-w-0 flex-[1_1_15rem] sm:max-w-sm">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input {...props} type="search" className={cn('h-9 w-full pl-9', props.className)} />
    </div>
  )
}

export function EntitySearch({
  action,
  params,
  query,
  label,
  children,
}: {
  action: string
  params: Record<string, string | undefined>
  query: string
  label: string
  children?: ReactNode
}) {
  return (
    <form action={action} aria-label={label} className="flex min-w-0 flex-[1_1_17rem] items-center gap-2">
      {Object.entries(params).map(
        ([name, value]) => value && <input key={name} type="hidden" name={name} value={value} />,
      )}
      <EntitySearchInput
        key={query}
        name="q"
        defaultValue={query}
        aria-label={label}
        placeholder={label}
        maxLength={120}
      />
      {children}
      <Button type="submit" variant="outline">
        Search
      </Button>
    </form>
  )
}

export function EntityCount({ count, singular, pageOnly }: { count: number; singular: string; pageOnly?: boolean }) {
  return (
    <p className="ml-auto shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground" role="status">
      {`${count} ${singular}${count === 1 ? '' : 's'}${pageOnly ? ' on this page' : ''}`}
    </p>
  )
}
