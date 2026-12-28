'use client'

import { useEffect, useRef, useState } from 'react'
import { TestRunStatus } from '@prisma/client'

import { getTestRunLogsAction } from '@/actions/test-run/test-run-actions'

import {
  createLogMessage,
  dispatchTestRunExit,
  isFatalLogStreamError,
  isTerminalRunStatus,
  parseLogMessages,
  type ConnectionStatus,
  type LogMessage,
} from './log-viewer-helpers'

type UseLogViewerParams = {
  testRunId: string
  targetProjectId?: string
  status?: TestRunStatus
}

export function useLogViewer({ testRunId, targetProjectId, status }: UseLogViewerParams) {
  const [logs, setLogs] = useState<LogMessage[]>([])
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting')
  const [error, setError] = useState<string | null>(null)

  const [archivedRun, setArchivedRun] = useState<string>()
  const useStoredLogs = isTerminalRunStatus(status) || archivedRun === testRunId

  const wasConnectedRef = useRef(false)
  const shouldStopReconnectingRef = useRef(false)

  useEffect(() => {
    if (!useStoredLogs) {
      return
    }

    queueMicrotask(() => setConnectionStatus('loading'))

    let active = true
    getTestRunLogsAction(testRunId, targetProjectId)
      .then(response => {
        if (!active) return
        if (response.error) {
          setError(response.error)
          setConnectionStatus('error')
          return
        }

        setError(null)
        setLogs(parseLogMessages(response.data))
        setConnectionStatus('completed')
      })
      .catch(error => {
        if (!active) return
        console.error('[LogViewer] Error loading logs from database:', error)
        setError('Failed to load logs from database')
        setConnectionStatus('error')
      })
    return () => {
      active = false
    }
  }, [useStoredLogs, targetProjectId, testRunId])

  useEffect(() => {
    if (useStoredLogs) {
      return
    }

    // Each connection replays stdout and stderr separately, then continues with live output.
    const lastPosition = { stdout: -1, stderr: -1 }
    let announced = false
    let pending: LogMessage[] = []
    let frame: number | undefined
    const flush = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      if (!pending.length) return
      const batch = pending
      pending = []
      setLogs(previous => previous.concat(batch))
    }
    const append = (log: LogMessage) => {
      pending.push(log)
      frame ??= requestAnimationFrame(flush)
    }

    const query = targetProjectId ? `?targetProjectId=${encodeURIComponent(targetProjectId)}` : ''
    const eventSource = new EventSource(`/api/test-runs/${testRunId}/logs${query}`)

    eventSource.addEventListener('archived', () => {
      eventSource.close()
      setArchivedRun(testRunId)
      dispatchTestRunExit(testRunId)
    })

    eventSource.onopen = () => {
      wasConnectedRef.current = true
      setConnectionStatus('connected')
      setError(null)
    }

    eventSource.onerror = error => {
      // Named SSE error messages are handled below. Only transport errors change the retry state.
      if (error instanceof MessageEvent) return
      const readyState = eventSource.readyState

      if (readyState === EventSource.CONNECTING) {
        setConnectionStatus('reconnecting')
        return
      }

      if (readyState === EventSource.CLOSED) {
        if (!wasConnectedRef.current) {
          shouldStopReconnectingRef.current = true
          eventSource.close()
          setConnectionStatus('error')
          setError(
            'Failed to connect to log stream. The test run may not be running or the process has ended. Please check the server logs for more details.',
          )
          return
        }

        setConnectionStatus('disconnected')
        setError('The log stream was interrupted. Reopen Technical logs to reconnect.')

        if (shouldStopReconnectingRef.current) {
          eventSource.close()
        }
        return
      }

      console.error(`[LogViewer] SSE error for testRunId: ${testRunId}`, error, 'readyState:', readyState)
      setConnectionStatus('error')
      setError(`Failed to connect to log stream (readyState: ${readyState}). Check server logs for details.`)
      shouldStopReconnectingRef.current = true
      eventSource.close()
    }

    eventSource.addEventListener('connected', (event: MessageEvent) => {
      try {
        if (!event.data) {
          return
        }

        const data = JSON.parse(event.data)
        if (announced) return
        announced = true
        append(createLogMessage('status', data.message || 'Connected to log stream'))
      } catch (error) {
        console.error('[LogViewer] Error parsing connected event:', error, 'event.data:', event.data)
      }
    })

    eventSource.addEventListener('log', (event: MessageEvent) => {
      try {
        if (!event.data) {
          return
        }

        const data = JSON.parse(event.data)

        const type = data.type === 'stderr' ? 'stderr' : 'stdout'
        if (Number.isSafeInteger(data.position)) {
          if (data.position <= lastPosition[type]) return
          lastPosition[type] = data.position
        }
        append(createLogMessage(data.type || 'stdout', data.message || ''))
      } catch (error) {
        console.error('[LogViewer] Error parsing log event:', error, 'event.data:', event.data)
      }
    })

    eventSource.addEventListener('exit', (event: MessageEvent) => {
      try {
        if (!event.data) {
          return
        }

        const data = JSON.parse(event.data)
        append(createLogMessage('status', `Process exited with code ${data.code}`))
      } catch (error) {
        console.error('[LogViewer] Error parsing exit event:', error, 'event.data:', event.data)
      } finally {
        flush()
        setConnectionStatus('completed')
        eventSource.close()
        dispatchTestRunExit(testRunId)
      }
    })

    eventSource.addEventListener('error', (event: MessageEvent) => {
      try {
        if (!event.data) {
          return
        }

        const data = JSON.parse(event.data)
        const errorMessage = data.error || data.message || 'Unknown error'

        append(createLogMessage('stderr', `Error: ${errorMessage}`))
        setConnectionStatus('error')

        if (isFatalLogStreamError(errorMessage)) {
          shouldStopReconnectingRef.current = true
          eventSource.close()
        }
      } catch (error) {
        console.error('[LogViewer] Error parsing error event:', error, 'event.data:', event.data)
      }
    })

    eventSource.addEventListener('scenario::end', (event: MessageEvent) => {
      try {
        if (!event.data) {
          return
        }

        const data = JSON.parse(event.data)
        const suffix = data.tracePath ? ' (trace available)' : ''
        append(createLogMessage('status', `Scenario completed: ${data.scenarioName} - ${data.status}${suffix}`))
      } catch (error) {
        console.error('[LogViewer] Error handling scenario::end event:', error, 'event.data:', event.data)
      }
    })

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      wasConnectedRef.current = false
      shouldStopReconnectingRef.current = false
      eventSource.close()
    }
  }, [useStoredLogs, targetProjectId, testRunId])

  return {
    logs,
    connectionStatus,
    error,
  }
}
