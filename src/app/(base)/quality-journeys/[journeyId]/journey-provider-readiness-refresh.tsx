'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

import type { JourneyProviderChoices, JourneyProviderChoiceScope } from '@/lib/quality-journey/journey-provider-choices'
import { managedWorkerProviders, type ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'

import { useJourneyProviderChoices } from '../use-journey-provider-choices'

export function JourneyProviderReadinessRefresh({
  initial,
  scope,
  provider,
  checkAlternatives,
}: {
  initial: JourneyProviderChoices
  scope: JourneyProviderChoiceScope
  provider: ManagedWorkerProvider
  checkAlternatives: boolean
}) {
  const router = useRouter()
  const choices = useJourneyProviderChoices(initial, scope)
  const readinessChanged = choices?.readiness[provider]?.state !== initial.readiness[provider]?.state
  const alternativesChanged =
    checkAlternatives &&
    managedWorkerProviders.some(
      candidate =>
        candidate !== provider &&
        Boolean(choices?.readiness[candidate]?.ready) !== Boolean(initial.readiness[candidate]?.ready),
    )

  useEffect(() => {
    if (readinessChanged || alternativesChanged) router.refresh()
  }, [router, readinessChanged, alternativesChanged])

  return null
}
