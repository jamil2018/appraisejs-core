'use client'

import { useEffect, useRef, useState } from 'react'
import { TestRunStatus } from '@prisma/client'
import { CheckCircle, LoaderCircle, Logs, Wifi, WifiOff, XCircle } from 'lucide-react'

import { cn } from '@/lib/utils'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/ui/status-badge'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { DownloadLogsButton } from './download-logs-button'
import { getConnectionStatusText, type ConnectionStatus } from './log-viewer-helpers'
import { useLogViewer } from './use-log-viewer'

type LogViewerProps = {
  testRunId: string
  targetProjectId?: string
  status?: TestRunStatus
  className?: string
}

const waiting = { statusIcon: <LoaderCircle className="size-4 motion-safe:animate-spin" />, tone: 'info' } as const
const logStatuses = {
  connecting: waiting,
  reconnecting: waiting,
  loading: waiting,
  connected: { statusIcon: <Wifi className="size-4" />, tone: 'success' },
  disconnected: { statusIcon: <WifiOff className="size-4" />, tone: 'neutral' },
  error: { statusIcon: <XCircle className="size-4" />, tone: 'danger' },
  completed: { statusIcon: <CheckCircle className="size-4" />, tone: 'neutral' },
} as const

function EmptyLogs({ status }: { status: ConnectionStatus }) {
  const busy = status === 'connecting' || status === 'loading' || status === 'reconnecting'
  return (
    <div className="flex items-center justify-center py-8 text-muted-foreground">
      {busy && <LoaderCircle className="mr-2 size-4 motion-safe:animate-spin" />}
      {!busy ? 'No logs available' : status === 'loading' ? 'Loading logs...' : 'Waiting for logs...'}
    </div>
  )
}

const pageSize = 500

export function LogViewer(props: LogViewerProps) {
  return <RunLogs key={JSON.stringify([props.targetProjectId, props.testRunId])} {...props} />
}

function RunLogs({ testRunId, targetProjectId, status, className }: LogViewerProps) {
  const { logs, connectionStatus, error } = useLogViewer({ testRunId, targetProjectId, status })
  const [pageStart, setPageStart] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const matching = search ? logs.filter(log => log.message.toLowerCase().includes(search.toLowerCase())) : logs
  const lastStart = Math.max(0, matching.length - pageSize)
  const start = Math.min(pageStart ?? lastStart, lastStart)
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const autoScrollRef = useRef(true)

  useEffect(() => {
    if (!autoScrollRef.current || !scrollAreaRef.current) {
      return
    }

    const scrollContainer = scrollAreaRef.current.querySelector('[data-slot="scroll-area-viewport"]')
    if (scrollContainer) {
      scrollContainer.scrollTop = scrollContainer.scrollHeight
    }
  }, [logs, start])

  const handleScroll = () => {
    if (!scrollAreaRef.current) {
      return
    }

    const scrollContainer = scrollAreaRef.current.querySelector('[data-slot="scroll-area-viewport"]')
    if (!scrollContainer) {
      return
    }

    const { scrollTop, scrollHeight, clientHeight } = scrollContainer
    autoScrollRef.current = scrollTop + clientHeight >= scrollHeight - 10
  }

  const { statusIcon, tone } = logStatuses[connectionStatus]

  return (
    <Card className="min-w-0">
      <CardHeader className="p-4">
        <CardTitle className="flex flex-wrap items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <Logs className="size-6" />
            Run logs
          </span>
          {connectionStatus === 'completed' || connectionStatus === 'disconnected' ? (
            <DownloadLogsButton testRunId={testRunId} targetProjectId={targetProjectId} />
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <div className={cn('flex min-w-0 flex-col gap-3', className)}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <StatusBadge label={getConnectionStatusText(connectionStatus)} icon={statusIcon} tone={tone} />
            {logs.length > 0 ? (
              <Badge variant="outline" className="font-mono text-xs">
                {logs.length} log{logs.length !== 1 ? 's' : ''}
              </Badge>
            ) : null}
          </div>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {(logs.length > pageSize || search) && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <input
                type="search"
                aria-label="Search run logs"
                placeholder="Search run logs"
                className="min-w-0 rounded border bg-background px-2 py-1"
                value={search}
                onChange={event => {
                  setSearch(event.target.value)
                  setPageStart(null)
                }}
              />
              <span>
                {matching.length ? start + 1 : 0}–{Math.min(start + pageSize, matching.length)} of {matching.length}
              </span>
              <button
                type="button"
                className="underline disabled:opacity-50"
                disabled={!start}
                onClick={() => setPageStart(Math.max(0, start - pageSize))}
              >
                Earlier
              </button>
              <button
                type="button"
                className="underline disabled:opacity-50"
                disabled={start === lastStart}
                onClick={() => setPageStart(start + pageSize >= lastStart ? null : start + pageSize)}
              >
                Later
              </button>
              <button
                type="button"
                className="underline disabled:opacity-50"
                disabled={pageStart === null}
                onClick={() => {
                  autoScrollRef.current = true
                  setPageStart(null)
                }}
              >
                Latest
              </button>
            </div>
          )}
          <ScrollArea
            ref={scrollAreaRef}
            className="h-[clamp(16rem,60vh,37.5rem)] w-full min-w-0 rounded-md border bg-muted/50 p-4 font-mono text-sm"
            onScrollCapture={handleScroll}
          >
            {logs.length === 0 && <EmptyLogs status={connectionStatus} />}
            {matching.slice(start, start + pageSize).map((log, index) => (
              <div
                key={start + index}
                className={cn(
                  'mb-1 grid min-w-0 grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1 whitespace-pre-wrap break-words sm:flex sm:gap-2',
                  log.type === 'stderr' && 'text-danger',
                  log.type === 'stdout' && 'text-foreground',
                  log.type === 'status' && 'font-semibold text-info',
                )}
              >
                <span className="shrink-0 text-xs text-muted-foreground">{log.timestamp.toLocaleTimeString()}</span>
                <span className="w-16 shrink-0 text-xs text-muted-foreground">[{log.type.toUpperCase()}]</span>
                <span className="col-span-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{log.message}</span>
              </div>
            ))}
          </ScrollArea>
        </div>
      </CardContent>
    </Card>
  )
}
