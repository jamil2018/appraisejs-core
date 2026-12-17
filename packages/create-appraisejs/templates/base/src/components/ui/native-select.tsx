import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

// Keep native grouped choices and platform pickers inside existing dialogs.
export function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative block min-w-0">
      <select
        className={cn(
          'app-field app-focus h-9 w-full min-w-0 appearance-none rounded-lg border pl-3 pr-8 text-sm disabled:cursor-not-allowed disabled:opacity-60 forced-colors:appearance-auto',
          className,
        )}
        {...props}
      />
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground forced-colors:hidden"
      />
    </span>
  )
}
