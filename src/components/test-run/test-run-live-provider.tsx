'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { getTestRunByIdAction } from '@/actions/test-run/test-run-actions'
import { getTestRunStatusAction } from '@/actions/test-run/test-run-status-actions'
import { getTestRunDetailsData, type TestRunDetailsData } from './test-run-details-helpers'
import {
  getTestRunHeaderPollMode,
  matchesTestRunExitEvent,
  type TestRunExitEventDetail,
} from './test-run-header-helpers'

const LiveRunContext = createContext<TestRunDetailsData | null>(null)

export function useLiveTestRun(initialTestRun: TestRunDetailsData) {
  return useContext(LiveRunContext) ?? initialTestRun
}

export function TestRunLiveProvider({
  initialTestRun,
  children,
}: {
  initialTestRun: TestRunDetailsData
  children: ReactNode
}) {
  const [testRun, setTestRun] = useState(initialTestRun)
  const current = useRef(testRun)
  const pending = useRef(false)
  const refreshPending = useRef<Promise<void> | null>(null)
  const reportDeadline = useRef<number | null>(null)
  const generation = useRef(0)
  current.current = testRun

  const refresh = useCallback(() => {
    if (refreshPending.current) return refreshPending.current
    const token = generation.current
    const request = (async () => {
      try {
        const response = await getTestRunByIdAction(initialTestRun.id, initialTestRun.targetProjectId)
        const next = getTestRunDetailsData(response.data)
        if (token === generation.current && next) setTestRun(next)
      } catch (error) {
        console.error('Error refreshing test run:', error)
      }
    })()
    refreshPending.current = request
    void request.finally(() => {
      if (refreshPending.current === request) refreshPending.current = null
    })
    return request
  }, [initialTestRun.id, initialTestRun.targetProjectId])

  useEffect(() => {
    generation.current += 1
    setTestRun(initialTestRun)
    const mode = getTestRunHeaderPollMode(initialTestRun)
    if (!mode) return
    reportDeadline.current = mode === 'report' ? Date.now() + 30000 : null
    let active = true
    const stop = () => window.clearInterval(interval)
    const tick = async () => {
      const run = current.current
      if (pending.current) return
      if (!getTestRunHeaderPollMode(run)) {
        stop()
        return
      }
      if (reportDeadline.current !== null && Date.now() > reportDeadline.current) {
        stop()
        return
      }
      pending.current = true
      try {
        const response = await getTestRunStatusAction(run.id, run.targetProjectId)
        if (!active || !response.success || !response.data) return
        const status = response.data
        if (status.status === 'COMPLETED' && !status.reportAvailable && reportDeadline.current === null)
          reportDeadline.current = Date.now() + 30000
        const previousCases = new Map(run.testCases.map(item => [item.id, item]))
        const changed =
          status.status !== run.status ||
          status.result !== run.result ||
          status.completedAt?.getTime() !== run.completedAt?.getTime() ||
          status.reportAvailable !== run.reports.length > 0 ||
          status.evidenceHealth !== run.evidenceHealth ||
          status.runSummary?.ownershipUnconfirmed !== run.runSummary?.ownershipUnconfirmed ||
          status.runSummary?.neverStarted !== run.runSummary?.neverStarted ||
          status.runSummary?.attempt?.state !== run.runSummary?.attempt?.state ||
          status.runSummary?.attempt?.id !== run.runSummary?.attempt?.id ||
          status.runSummary?.target !== run.runSummary?.target ||
          status.testCases.length !== run.testCases.length ||
          status.testCases.some(item => {
            const old = previousCases.get(item.id)
            return !old || old.status !== item.status || old.result !== item.result || old.tracePath !== item.tracePath
          })
        if (changed) await refresh()
      } catch (error) {
        console.error('Error polling test run status:', error)
      } finally {
        pending.current = false
      }
    }
    const interval = window.setInterval(() => {
      void tick()
    }, 2000)
    const onExit = (event: Event) => {
      if (matchesTestRunExitEvent((event as CustomEvent<TestRunExitEventDetail>).detail, initialTestRun.runId))
        void refresh()
    }
    window.addEventListener('testrun:exit', onExit)
    return () => {
      active = false
      generation.current += 1
      stop()
      window.removeEventListener('testrun:exit', onExit)
    }
  }, [initialTestRun, refresh])

  return <LiveRunContext.Provider value={testRun}>{children}</LiveRunContext.Provider>
}
