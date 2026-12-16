import { Check, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import styles from './agent-activity.module.css'

const drawings = {
  browser: (
    <>
      <path d="M9 18H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6M3 8h18" />
      <circle className={styles.ripple} cx="12" cy="12" r="3" />
      <path className={styles.pointer} d="m12 12 9 4-4 1.3L15.5 21Z" fill="currentColor" />
    </>
  ),
  query: (
    <>
      <ellipse cx="10" cy="6" rx="7" ry="3" />
      <path d="M3 6v12c0 1.7 3 3 7 3M17 6v4M3 12c0 1.7 3 3 7 3" />
      <path className={styles.draw} pathLength="1" d="m13 13 3 3-3 3m5 0h4" />
    </>
  ),
  layout: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
      <path className={styles.tile} d="M9 10v9" />
      <path className={styles.tile} d="M12 13h6" />
      <path className={styles.tile} d="M12 16h4" />
    </>
  ),
  write: (
    <>
      <path d="M4 20h15" />
      <path className={styles.pen} d="m5 16 1-4L16 2l3 3L9 15Z M14 4l3 3" />
    </>
  ),
  search: (
    <g className={styles.scan}>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 5 5" />
    </g>
  ),
  connect: (
    <>
      <circle cx="4" cy="12" r="2" />
      <circle cx="20" cy="12" r="2" />
      <path className={styles.draw} pathLength="1" d="M7 12h2l2-6 3 12 2-6h1" />
    </>
  ),
  verify: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <path className={styles.draw} pathLength="1" d="m7.5 12 3 3 6-6" />
    </>
  ),
  run: (
    <>
      <path className={styles.tile} d="m4 6 6 6-6 6" />
      <path className={styles.tile} d="m11 6 6 6-6 6" />
      <path className={styles.tile} d="M21 6v12" />
    </>
  ),
}
export type AgentWork = keyof typeof drawings

export function AgentIcon({ kind }: { kind: AgentWork }) {
  return (
    <svg
      aria-hidden="true"
      data-agent-icon={kind}
      className="size-[18px] shrink-0 overflow-visible"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {drawings[kind]}
    </svg>
  )
}

export function AgentWorking({ kind, children }: { kind: AgentWork; children: ReactNode }) {
  return (
    <div
      role="status"
      aria-atomic="true"
      className="flex min-w-0 items-center gap-2 text-[13px] font-normal leading-5 text-muted-foreground"
    >
      <AgentIcon kind={kind} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </div>
  )
}

export type CompletedActivity = { id: string; label: string }
export function AgentActivityLog({ entries }: { entries: CompletedActivity[] }) {
  if (!entries.length) return null
  const rows = entries.map(({ id, label }) => (
    <li key={id} className="flex items-center gap-2">
      <Check aria-hidden="true" className="mx-0.5 size-3.5 shrink-0" />
      <span>{label}</span>
    </li>
  ))
  return (
    <div
      role="log"
      aria-label="Completed activities"
      aria-relevant="additions"
      className="space-y-1 text-xs font-normal leading-5 text-muted-foreground"
    >
      {rows.length > 2 && (
        <details className="group/activity">
          <summary className="app-focus flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="mx-0.5 size-3.5 group-open/activity:rotate-90" />
            Earlier activity ({rows.length - 2})
          </summary>
          <ol className="space-y-1 pt-1">{rows.slice(0, -2)}</ol>
        </details>
      )}
      <ol className="space-y-1">{rows.slice(-2)}</ol>
    </div>
  )
}
