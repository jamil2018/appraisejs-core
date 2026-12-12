'use client'

import { Activity, ArrowRight } from 'lucide-react'
import Link from 'next/link'

import { StatusBadge } from '@/components/ui/status-badge'
import { useRunningTestRunsCount } from './use-running-test-runs-count'

interface OngoingTestRunsCardProps {
  initialCount: number
  link: string
  projectId: string
}

export default function OngoingTestRunsCard({ initialCount, link, projectId }: OngoingTestRunsCardProps) {
  const count = useRunningTestRunsCount(initialCount, projectId)
  const hasActiveRuns = count > 0

  const className =
    'flex min-h-20 w-full min-w-0 flex-col justify-between gap-2 rounded-xl border border-border/35 bg-muted/55 p-3 text-left'
  const content = (
    <>
      <span className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
        Running tests
        <Activity className="size-4 shrink-0" aria-hidden />
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-2xl font-semibold tabular-nums text-foreground">{count}</span>
        <StatusBadge label={hasActiveRuns ? 'Active' : 'Idle'} tone={hasActiveRuns ? 'info' : 'neutral'} />
        {hasActiveRuns && <ArrowRight className="size-4 text-muted-foreground" aria-hidden />}
      </div>
    </>
  )
  return hasActiveRuns ? (
    <Link href={link} prefetch={false} className={className + ' app-focus hover:bg-accent'}>
      {content}
    </Link>
  ) : (
    <div className={className}>{content}</div>
  )
}
