import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

/** Supporting detail stays one click away from the result. */
export function ReportSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <details className="group/section">
        <summary className="app-focus flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium hover:bg-muted/50 sm:px-5">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground group-open/section:rotate-90"
          />
          {title}
        </summary>
        <div className="border-t">{children}</div>
      </details>
    </section>
  )
}
