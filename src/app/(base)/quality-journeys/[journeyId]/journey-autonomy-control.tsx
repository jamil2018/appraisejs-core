'use client'

import { useRouter } from 'next/navigation'
import { useOptimistic, useTransition } from 'react'

import { AutonomyDial } from '@/components/quality-journey/autonomy-dial'
import { toast } from '@/hooks/use-toast'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'

import { setQualityJourneyAutonomyAction } from '../quality-journey-actions'

/** Changes a running Journey. A review that is waiting now is taken at once if the new setting allows it. */
export function JourneyAutonomyControl({ journeyId, autonomy }: { journeyId: string; autonomy: JourneyAutonomy }) {
  const { refresh } = useRouter()
  const [pending, startTransition] = useTransition()
  const [value, setValue] = useOptimistic(autonomy)
  return (
    <AutonomyDial
      value={value}
      disabled={pending}
      scope="This applies to the current Journey from now on."
      onChange={next =>
        startTransition(async () => {
          setValue(next)
          const result = await setQualityJourneyAutonomyAction({ journeyId, autonomy: next }).catch(() => null)
          if (!result?.success)
            toast({
              title: 'Autonomy not changed',
              description: result?.error ?? 'Appraise could not confirm the change. Try again.',
              variant: 'destructive',
            })
          refresh()
        })
      }
    />
  )
}
