import { StatusBadge } from '@/components/ui/status-badge'
import type { ComponentProps } from 'react'
import type { getQualityJourneyExecution } from '@/services/coordinator/quality-journey-execution-service'

import { retryBadges, retryDiscoveryState } from './retry-discovery-state'

type Cycle = Awaited<ReturnType<typeof getQualityJourneyExecution>>['cycles'][number]
type Tone = ComponentProps<typeof StatusBadge>['tone']

const readable = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replaceAll('_', ' ')

function detailBadge(cycle: Cycle) {
  if (cycle.testRuns.some(run => run.diagnostic)) return { label: 'Needs attention', tone: 'warning' as const }
  const retry = retryDiscoveryState(cycle.retryDiscovery)
  if (retry)
    return { label: retryBadges[retry], tone: retry === 'retryChecking' ? ('info' as const) : ('warning' as const) }
  const tones = {
    COMPLETED: 'success',
    FAILED: 'danger',
    CANCELLING: 'warning',
    RESERVED: 'info',
    RUNNING: 'info',
  } as const
  return { label: readable(cycle.status), tone: tones[cycle.status as keyof typeof tones] ?? ('neutral' as const) }
}

function chatTone(cycle: Cycle, unknown: boolean, retry: ReturnType<typeof retryDiscoveryState>): Tone {
  if (cycle.status === 'FAILED') return 'danger'
  if (cycle.status === 'CANCELLING' || unknown || (retry && retry !== 'retryChecking')) return 'warning'
  if (cycle.status === 'RESERVED' || cycle.status === 'RUNNING') return 'info'
  return 'neutral'
}

function chatBadge(cycle: Cycle): { label: string; tone: Tone } {
  const unknown = cycle.testRuns.some(run => run.diagnostic?.duplicateLaunchPrevented)
  const retry = unknown ? undefined : retryDiscoveryState(cycle.retryDiscovery)
  return {
    label: unknown ? 'Needs attention' : retry ? retryBadges[retry] : readable(cycle.status),
    tone: chatTone(cycle, unknown, retry),
  }
}

export function ExecutionBadge({ cycle, view = 'detail' }: { cycle: Cycle; view?: 'chat' | 'detail' }) {
  const badge = view === 'chat' ? chatBadge(cycle) : detailBadge(cycle)
  return <StatusBadge label={badge.label} tone={badge.tone} />
}
