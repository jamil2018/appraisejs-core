'use client'

import { deleteTestRunAction, getTestRunByIdAction } from '@/actions/test-run/test-run-actions'
import { DataTable } from '@/components/ui/data-table'
import { Environment, Tag, TestRun, TestRunTestCase, TestRunStatus } from '@prisma/client'
import React, { useEffect, useState, useRef, useMemo } from 'react'
import { testRunTableCols } from './test-run-table-columns'

type TestRunData = TestRun & {
  testCases: TestRunTestCase[]
  tags: Tag[]
  environment: Environment
}

interface TestRunTableProps {
  initialData: TestRunData[]
  filter: 'recentFailed' | 'all'
  moduleId?: string
  q?: string
  cursor?: string
  searchToolbar?: React.ReactNode
}

const TestRunTable = ({ initialData, filter = 'all', moduleId, q, cursor, searchToolbar }: TestRunTableProps) => {
  const [testRuns, setTestRuns] = useState<TestRunData[]>(initialData)
  const columns = useMemo(() => testRunTableCols(moduleId, filter, q, cursor), [moduleId, filter, q, cursor])
  const viewKey = `test-runs:${initialData[0].targetProjectId}:${moduleId ?? 'project'}:${filter}`
  const pollingRef = useRef<NodeJS.Timeout | null>(null)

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

    pollingRef.current = setInterval(() => {
      void (async () => {
        try {
          const responses = await Promise.all(runningTestRunIds.map(id => getTestRunByIdAction(id)))

          const updates = responses.flatMap(({ data, error }) => {
            if (error || !data) {
              return []
            }

            const testRun = data as TestRun & {
              testCases: (TestRunTestCase & { testCase: { title: string } })[]
              tags: Tag[]
              environment: Environment
            }

            return [
              {
                ...testRun,
                testCases: testRun.testCases.map(tc => ({
                  id: tc.id,
                  testRunId: tc.testRunId,
                  testCaseId: tc.testCaseId,
                  status: tc.status,
                  result: tc.result,
                })) as TestRunTestCase[],
              } as TestRunData,
            ]
          })

          setTestRuns(prev =>
            prev.map(tr => {
              const update = updates.find(u => u.id === tr.id)
              return update || tr
            }),
          )

          const stillRunning = updates.filter(
            u =>
              u.status === TestRunStatus.RUNNING ||
              u.status === TestRunStatus.QUEUED ||
              u.status === TestRunStatus.CANCELLING,
          )

          if (stillRunning.length === 0 && pollingRef.current) {
            clearInterval(pollingRef.current)
            pollingRef.current = null
          }
        } catch (error) {
          console.error('Error polling test runs status:', error)
        }
      })()
    }, 2000) // Poll every 2 seconds

    return () => {
      if (pollingRef.current) {
        clearInterval(pollingRef.current)
        pollingRef.current = null
      }
    }
  }, [runningTestRunIdsKey, runningTestRunIds])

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
