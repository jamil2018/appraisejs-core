import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import { ArrowUpRight, CircleAlert, History } from 'lucide-react'
import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { withProjectScope } from '@/lib/project-scope'
import {
  listRecentJourneyNavigation,
  type JourneyNavigationItem,
} from '@/services/coordinator/quality-journey-query-service'

const attention = new Map([
  ['ANALYSIS_REVIEW', 'Review criteria'],
  ['SCENARIO_REVIEW', 'Review scenarios'],
  ['REPORT_REVIEW', 'Review results'],
  ['BLOCKED', 'Blocked'],
  ['PAUSED', 'Paused'],
])

function BriefAttentionRow({ item, projectId }: { item: JourneyNavigationItem; projectId: string }) {
  const id = encodeURIComponent(item.id)
  return (
    <li>
      <Link
        className="app-focus app-nav-item flex min-h-10 items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted"
        href={withProjectScope(`/quality-journeys/${id}`, projectId)}
        prefetch={false}
      >
        {item.provider ? (
          <ProviderIcon provider={item.provider} label />
        ) : (
          <CircleAlert className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate" title={item.title}>
          {item.title}
        </span>
        <span className="shrink-0 text-right text-xs text-muted-foreground">
          {attention.get(item.status) ?? 'Journey'}
        </span>
        <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Link>
    </li>
  )
}

export async function BriefAttention({ projectId }: { projectId: string }) {
  const recent = (await listRecentJourneyNavigation([projectId]))[projectId] ?? []
  const items = recent.filter(item => attention.has(item.status)).slice(0, 3)
  if (items.length === 0) return null

  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" type="button" variant="ghost" />}>
        <History aria-hidden="true" />
        <span>Continue your work</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(25rem,calc(100vw-2rem))] p-2" aria-label="Recent Journey work">
        <ul>
          {items.map(item => (
            <BriefAttentionRow key={item.id} item={item} projectId={projectId} />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
