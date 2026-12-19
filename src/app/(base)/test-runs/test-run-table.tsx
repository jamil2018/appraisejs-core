'use client'

import { deleteTestRunAction } from '@/actions/test-run/test-run-actions'
import { getTestRunStatusesAction } from '@/actions/test-run/test-run-status-actions'
import { DataTable } from '@/components/ui/data-table'
import { TestRunStatus } from '@prisma/client'
import React, { useEffect, useState, useRef, useMemo } from 'react'
import { testRunTableCols, type TestRunRow } from './test-run-table-columns'

interface TestRunTableProps {
  initialData: TestRunRow[]
  filter: 'recentFailed' | 'all'
  moduleId?: string
  q?: string
  cursor?: string
  searchToolbar?: React.ReactNode
}

const TestRunTable = ({ initialData, filter = 'all', moduleId, q, cursor, searchToolbar }: TestRunTableProps) => {
  const [testRuns, setTestRuns] = useState<TestRunRow[]>(initialData)
  const targetProjectId = initialData[0].targetProjectId
  const columns = useMemo(() => testRunTableCols(moduleId, filter, q, cursor), [moduleId, filter, q, cursor])
  const viewKey = `test-runs:${initialData[0].targetProjectId}:${moduleId ?? 'project'}:${filter}`
  const pollingRef = useRef<NodeJS.Timeout | null>(null)
  const requestPending = useRef(false)

  // Memoize running test run IDs to avoid unnecessary effect re-runs
  // Include RUNNING, QUEUED, and CANCELLING statuses for polling
  const runningTestRunIds = useMemo(() => {
    return testRuns.reduce<string[]>((ids, tr) => {
      if (
        tr.status === TestRunStatus.RUNNING ||
        tr.status === TestRunStatus.QUEUED ||
        tr.status === TestRunStatus.CANCELLING
      ) {
        ids.push(tr.id)
      }

      return ids
    }, [])
  }, [testRuns])

  // Create a stable dependency string for useEffect
  const runningTestRunIdsKey = useMemo(() => runningTestRunIds.join(','), [runningTestRunIds])

  // Poll for status updates while test runs are running
  useEffect(() => {
    // Clear any existing polling interval
    if (pollingRef.current) {
      clearInterval(pollingRef.current)
      pollingRef.current = null
    }

    // If no running test runs, don't poll
    if (runningTestRunIds.length === 0) {
      return
    }

    let active = true
    pollingRef.current = setInterval(() => {
      if (requestPending.current) return
      requestPending.current = true
      void (async () => {
        try {
          const response = await getTestRunStatusesAction(runningTestRunIds, targetProjectId)
          if (!active || !response.success) return
          const updates = new Map(response.data.map(item => [item.id, item]))
          setTestRuns(prev =>
            prev.map(run => {
              const update = updates.get(run.id)
              if (!update) return run
              return {
                ...run,
                status: update.status,
                result: update.result,
                completedAt: update.completedAt,
                evidenceHealth: update.evidenceHealth,
                runSummary: update.runSummary,
              }
            }),
          )
        } catch (error) {
          console.error('Error polling test runs status:', error)
        } finally {
          requestPending.current = false
        }
      })()
    }, 2000) // Poll every 2 seconds

    return () => {
      active = false
      if (pollingRef.current) {
        clearInterval(pollingRef.current)
        pollingRef.current = null
      }
    }
  }, [runningTestRunIdsKey, runningTestRunIds, targetProjectId])

  return (
    <>
      <DataTable
        tableLabel="Test runs"
        columns={columns}
        data={testRuns}
        filterColumn="name"
        filterPlaceholder="Search test runs"
        searchToolbar={searchToolbar}
        pinRowActions
        deleteAction={deleteTestRunAction}
        density="compact"
        initialColumnVisibility={{
          runId: false,
          testWorkersCount: false,
          browserEngine: false,
          tags: false,
          completedAt: false,
        }}
        key={viewKey}
        viewKey={viewKey}
      />
    </>
  )
}

export default TestRunTable
