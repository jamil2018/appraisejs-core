import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

export function EvidenceDisclosure({
  title,
  children,
  compact = false,
  defaultOpen = false,
  className,
}: {
  title: string
  children: ReactNode
  compact?: boolean
  defaultOpen?: boolean
  className?: string
}) {
  return (
    <details
      open={defaultOpen || undefined}
      className={cn('group/evidence min-w-0 rounded-xl border border-border bg-card/50', className)}
    >
      <summary
        className={cn(
          'app-focus flex cursor-pointer list-none items-center gap-2 rounded-xl font-medium [&::-webkit-details-marker]:hidden',
          compact ? 'px-3 py-2 text-xs' : 'px-4 py-3 text-sm',
        )}
      >
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground group-open/evidence:rotate-90 motion-safe:transition-transform"
        />
        {title}
      </summary>
      <div className={cn('min-w-0 border-t border-border', compact ? 'p-3' : 'p-4')}>{children}</div>
    </details>
  )
}
