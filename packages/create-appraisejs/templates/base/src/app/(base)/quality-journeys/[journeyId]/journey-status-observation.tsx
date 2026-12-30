'use client'

import { useRouter } from 'next/navigation'
import { createContext, useCallback, use, useEffect, useRef, useState, useTransition, type ReactNode } from 'react'

import { readQualityJourneyStatusAction } from '../quality-journey-status-actions'
import type { QualityJourneyStatusSnapshot } from '@/services/coordinator/quality-journey-query-service'

const INITIAL_POLL_DELAY_MS = 10_000
const MAX_POLL_DELAY_MS = 60_000
// A run can start without a click, and its tests can ask the person before they change data.
const inlineStages = new Set(['ANALYSIS_REVIEW', 'SCENARIO_REVIEW', 'EXECUTION', 'REPORT_REVIEW'])

function preparationJustCompleted(scope: ObservationScope, snapshot: QualityJourneyStatusSnapshot) {
  // Preparation can finish while the page loads, which pairs prepared tests with the earlier Journey version.
  // That page can't start a run, so it doesn't count as showing the prepared result.
  const previous =
    scope.version >= snapshot.lifecycle.version &&
    (scope.renderedPreparationReady ?? scope.initialSnapshot?.presentation?.preparationReady)
  return snapshot.lifecycle.stage === 'AUTOMATION' && snapshot.presentation?.preparationReady && !previous
}

function recoveryJustBecameAvailable(scope: ObservationScope, snapshot: QualityJourneyStatusSnapshot) {
  return (
    snapshot.lifecycle.status === 'ACTIVE' &&
    snapshot.activity?.needsRecovery &&
    (!scope.initialSnapshot?.activity?.needsRecovery || scope.initialSnapshot.activity.id !== snapshot.activity.id)
  )
}

function preparationJustStopped(scope: ObservationScope, snapshot: QualityJourneyStatusSnapshot) {
  return (
    snapshot.lifecycle.stage === 'AUTOMATION' &&
    snapshot.activity?.preparationFailure &&
    !scope.initialSnapshot?.activity?.preparationFailure
  )
}

function preparationFailureAttempt(snapshot: QualityJourneyStatusSnapshot) {
  return snapshot.activity?.preparationFailure ? snapshot.activity.id : null
}

function versionAvailable(scope: ObservationScope, snapshot: QualityJourneyStatusSnapshot, stateHash: string) {
  return (
    snapshot.lifecycle.version > scope.version ||
    snapshot.lifecycle.stateHash !== stateHash ||
    preparationJustCompleted(scope, snapshot) ||
    preparationJustStopped(scope, snapshot) ||
    recoveryJustBecameAvailable(scope, snapshot)
  )
}

function reviewInProgress(stage: string) {
  return (
    ['ANALYSIS_REVIEW', 'SCENARIO_REVIEW', 'REPORT_REVIEW', 'DISCOVERY', 'EXECUTION'].includes(stage) ||
    document.querySelector('main textarea, main input:not([type="hidden"]), main [contenteditable="true"]')
  )
}

function hasNewInlineWork(scope: ObservationScope, snapshot: QualityJourneyStatusSnapshot) {
  const stage = snapshot.lifecycle.stage
  if (scope.unifiedDesign && stage === 'DISCOVERY' && scope.stage !== stage) return true
  if (scope.stage === 'EXECUTION' && stage === 'TRIAGE') return true
  if (stage !== scope.stage && inlineStages.has(stage)) return true
  if (recoveryJustBecameAvailable(scope, snapshot)) return true
  if (preparationJustCompleted(scope, snapshot) || preparationJustStopped(scope, snapshot)) return true
  return hasNewJourneyAttention(scope, snapshot.attention)
}

function hasNewJourneyAttention(scope: ObservationScope, current: QualityJourneyStatusSnapshot['attention']) {
  // The status read can already include a question that arrived after the page read its review data.
  const previous = scope.initialSnapshot?.attention
  return (
    current.unresolvedQuestionCount > (scope.renderedQuestionCount ?? previous?.unresolvedQuestionCount ?? 0) ||
    (current.awaitingExecutionConsent && !previous?.awaitingExecutionConsent)
  )
}

type ObservationState = {
  snapshot: QualityJourneyStatusSnapshot | null
  isChecking: boolean
  isOutdated: boolean
}

type ObservationControl = {
  inFlight: boolean
  reconnectPending: boolean
  pollDelay: number
  nextAutomaticCheck: number
  lastStreamUpdate: number
}

type JourneyStatusFreshness = {
  newerVersionAvailable: boolean
  loadingNewerVersion: boolean
  loadNewerVersion(): void
}

const JourneyStatusFreshnessContext = createContext<JourneyStatusFreshness | null>(null)

function initialState(): ObservationState {
  return {
    snapshot: null,
    isChecking: false,
    isOutdated: false,
  }
}

function initialControl(): ObservationControl {
  return {
    inFlight: false,
    reconnectPending: false,
    pollDelay: INITIAL_POLL_DELAY_MS,
    nextAutomaticCheck: 0,
    lastStreamUpdate: Number.NEGATIVE_INFINITY,
  }
}

function mayCheck(control: ObservationControl, manual: boolean): boolean {
  return !control.inFlight && (manual || document.visibilityState === 'visible')
}

function automaticCheckIsDue(control: ObservationControl, manual: boolean): boolean {
  const now = Date.now()
  return manual || (now >= control.nextAutomaticCheck && now - control.lastStreamUpdate >= INITIAL_POLL_DELAY_MS)
}

async function readSnapshot(journeyId: string, projectId: string): Promise<QualityJourneyStatusSnapshot | null> {
  try {
    const result = await readQualityJourneyStatusAction({ journeyId, projectId })
    const snapshot = result.success ? (result.data as QualityJourneyStatusSnapshot | undefined) : null
    return snapshot?.journeyId === journeyId && snapshot.targetProjectId === projectId ? snapshot : null
  } catch {
    return null
  }
}

function nextPollDelay(control: ObservationControl, snapshot: QualityJourneyStatusSnapshot | null): number {
  return snapshot ? INITIAL_POLL_DELAY_MS : Math.min(control.pollDelay * 2, MAX_POLL_DELAY_MS)
}

function nextState(current: ObservationState, snapshot: QualityJourneyStatusSnapshot | null): ObservationState {
  if (!snapshot || (current.snapshot && snapshot.lifecycle.version < current.snapshot.lifecycle.version))
    return { ...current, isChecking: false, isOutdated: true }
  if (
    current.snapshot &&
    snapshot.lifecycle.version === current.snapshot.lifecycle.version &&
    snapshot.lifecycle.stateHash !== current.snapshot.lifecycle.stateHash
  )
    return { ...current, isChecking: false, isOutdated: true }
  if (current.snapshot && current.snapshot.observedAt > snapshot.observedAt) return { ...current, isChecking: false }
  return {
    snapshot,
    isChecking: false,
    isOutdated: false,
  }
}

type ObservationScope = {
  journeyId: string
  projectId: string
  stage: string
  version: number
  initialSnapshot?: QualityJourneyStatusSnapshot | null
  renderedPreparationReady?: boolean
  renderedQuestionCount?: number
  liveProgress?: boolean
  unifiedDesign?: boolean
}

function useJourneyStatusObservation({ journeyId, projectId, stage, version, initialSnapshot }: ObservationScope) {
  const [state, setState] = useState(initialState)
  const control = useRef(initialControl())
  const latest =
    initialSnapshot && (!state.snapshot || initialSnapshot.observedAt > state.snapshot.observedAt)
      ? initialSnapshot
      : state.snapshot
  const snapshot = latest && latest.lifecycle.version >= version ? latest : null
  const stopped = stage === 'CLOSED' || Boolean(snapshot?.closed)

  const checkForUpdates = useCallback(
    async (manual = false, reconnect = false) => {
      if (reconnect && !stopped && control.current.inFlight) {
        control.current.reconnectPending = true
        return
      }
      if (stopped || !mayCheck(control.current, manual) || !automaticCheckIsDue(control.current, manual)) return

      control.current.inFlight = true
      setState(current => ({ ...current, isChecking: true }))
      let snapshot
      do {
        control.current.reconnectPending = false
        const response = await readSnapshot(journeyId, projectId)
        snapshot = response && response.lifecycle.version >= version ? response : null
      } while (control.current.reconnectPending && !snapshot?.closed)
      control.current.inFlight = false
      control.current.pollDelay = nextPollDelay(control.current, snapshot)
      control.current.nextAutomaticCheck = Date.now() + control.current.pollDelay
      setState(current => nextState(current, snapshot))
    },
    [journeyId, projectId, stopped, version],
  )

  const receiveSnapshot = useCallback(
    (update: QualityJourneyStatusSnapshot) => {
      if (update.journeyId !== journeyId || update.targetProjectId !== projectId || update.lifecycle.version < version)
        return
      control.current.lastStreamUpdate = Date.now()
      setState(current => nextState(current, update))
    },
    [journeyId, projectId, version],
  )

  return {
    ...state,
    snapshot,
    lastCheckedAt: snapshot?.observedAt ?? null,
    automaticPollingStopped: stopped,
    checkForUpdates,
    receiveSnapshot,
  }
}

function useVisibleJourneyStatusPolling({
  stopped,
  checkForUpdates,
  refreshChatSnapshot,
}: {
  stopped: boolean
  checkForUpdates: (manual?: boolean, reconnect?: boolean) => Promise<void>
  refreshChatSnapshot?: boolean
}) {
  useEffect(() => {
    if (stopped) return
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') void checkForUpdates(refreshChatSnapshot)
    }
    const checkAfterReconnect = () => {
      if (document.visibilityState === 'visible') void checkForUpdates(true, true)
    }
    const timer = window.setInterval(() => void checkForUpdates(), INITIAL_POLL_DELAY_MS)
    document.addEventListener('visibilitychange', checkWhenVisible)
    if (refreshChatSnapshot) window.addEventListener('online', checkAfterReconnect)
    checkWhenVisible()
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', checkWhenVisible)
      window.removeEventListener('online', checkAfterReconnect)
    }
  }, [checkForUpdates, refreshChatSnapshot, stopped])
}

function useLiveJourneyStatus(
  { journeyId, projectId }: ObservationScope,
  enabled: boolean,
  receiveSnapshot: (update: QualityJourneyStatusSnapshot) => void,
) {
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return
    const url = `/api/quality-journeys/${encodeURIComponent(journeyId)}/progress?project=${encodeURIComponent(projectId)}`
    let source: EventSource | undefined
    const reconcileVisibility = () => {
      if (document.visibilityState !== 'visible') {
        source?.close()
        source = undefined
      } else if (!source) {
        source = new EventSource(url)
        source.onmessage = event => {
          try {
            const update = JSON.parse(event.data) as QualityJourneyStatusSnapshot | null
            if (update?.lifecycle && typeof update.observedAt === 'string') receiveSnapshot(update)
          } catch {
            // A malformed update cannot replace the last confirmed snapshot.
          }
        }
      }
    }
    reconcileVisibility()
    document.addEventListener('visibilitychange', reconcileVisibility)
    return () => {
      source?.close()
      document.removeEventListener('visibilitychange', reconcileVisibility)
    }
  }, [enabled, journeyId, projectId, receiveSnapshot])
}

type ProviderProps = ObservationScope & { stateHash: string; refreshChatSnapshot?: boolean; children: ReactNode }

export function JourneyStatusObservationProvider(props: ProviderProps) {
  return <ScopedJourneyStatusObservation key={JSON.stringify([props.projectId, props.journeyId])} {...props} />
}

function ScopedJourneyStatusObservation({ stateHash, children, refreshChatSnapshot, ...scope }: ProviderProps) {
  const observation = useJourneyStatusObservation(scope)
  useVisibleJourneyStatusPolling({
    stopped: observation.automaticPollingStopped,
    checkForUpdates: observation.checkForUpdates,
    refreshChatSnapshot,
  })
  useLiveJourneyStatus(
    scope,
    Boolean(
      scope.liveProgress && !observation.automaticPollingStopped && observation.snapshot?.lifecycle.status !== 'PAUSED',
    ),
    observation.receiveSnapshot,
  )
  const { refresh } = useRouter()
  const [loadingNewerVersion, startTransition] = useTransition()
  const newerVersionAvailable = Boolean(
    observation.snapshot && versionAvailable(scope, observation.snapshot, stateHash),
  )
  const loadNewerVersion = useCallback(() => startTransition(refresh), [refresh, startTransition])
  const newInlineWork = Boolean(observation.snapshot && hasNewInlineWork(scope, observation.snapshot))

  const loaded = useRef<string | null>(null)
  useEffect(() => {
    const revision = observation.snapshot
      ? JSON.stringify([
          observation.snapshot.lifecycle.version,
          observation.snapshot.lifecycle.stateHash,
          observation.snapshot.presentation?.preparationReady,
          preparationFailureAttempt(observation.snapshot),
          observation.snapshot.activity?.needsRecovery ? observation.snapshot.activity.id : null,
        ])
      : null
    // A reviewer can still be comparing an exact revision or editing a response.
    // Leave those screens in place until the user loads the change.
    if (
      !revision ||
      !newerVersionAvailable ||
      loaded.current === revision ||
      (!refreshChatSnapshot && !newInlineWork && reviewInProgress(scope.stage))
    )
      return
    // Next.js replaces the page with the browser's error page when a refresh fails.
    // The check after reconnecting brings a new snapshot, which loads the change.
    if (!navigator.onLine) return
    loaded.current = revision
    loadNewerVersion()
  }, [observation.snapshot, newerVersionAvailable, newInlineWork, scope.stage, loadNewerVersion, refreshChatSnapshot])

  return (
    <JourneyStatusFreshnessContext.Provider value={{ newerVersionAvailable, loadingNewerVersion, loadNewerVersion }}>
      <JourneyStatusObservationContext.Provider value={observation}>
        {children}
      </JourneyStatusObservationContext.Provider>
    </JourneyStatusFreshnessContext.Provider>
  )
}

const JourneyStatusObservationContext = createContext<ReturnType<typeof useJourneyStatusObservation> | null>(null)

export function useJourneyStatusObservationContext() {
  const observation = use(JourneyStatusObservationContext)
  if (!observation) throw new Error('Journey status observation is unavailable.')
  return observation
}

export function useJourneyStatusFreshness(): JourneyStatusFreshness {
  return (
    use(JourneyStatusFreshnessContext) ?? {
      newerVersionAvailable: false,
      loadingNewerVersion: false,
      loadNewerVersion: () => undefined,
    }
  )
}
