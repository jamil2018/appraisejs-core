'use client'

import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { ColumnDef } from '@tanstack/react-table'
import TableActions, { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { Tag, TestCase, TestCaseMetrics } from '@prisma/client'
import { deleteTestCaseAction } from '@/actions/test-case/test-case-actions'
import { DateTimeCell, NameCell } from '@/components/table/table-cells'
import { createDataTableSelectionColumn } from '@/components/ui/data-table-selection-column'
import { withProjectScope } from '@/lib/project-scope'

export const testCasesMetricTableCols: ColumnDef<TestCaseMetrics & { testCase: TestCase & { tags: Tag[] } }>[] = [
  createDataTableSelectionColumn<TestCaseMetrics & { testCase: TestCase & { tags: Tag[] } }>(row => row.testCase.title),
  {
    id: 'testCase.title',
    accessorKey: 'testCase.title',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Test Scenario Title" />,
    cell: ({ row }) => {
      const testCase = row.original.testCase
      return <NameCell>{testCase.title}</NameCell>
    },
  },
  {
    accessorKey: 'testCase.description',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Test Scenario Description" />,
    cell: ({ row }) => {
      const testCase = row.original.testCase
      return <div>{testCase.description}</div>
    },
  },
  {
    accessorKey: 'consecutiveFailures',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Consecutive Failures" />,
  },
  {
    accessorKey: 'failureRate',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Failure Rate" />,
    cell: ({ row }) => {
      const testCaseMetrics = row.original
      return <div>{((testCaseMetrics.failureRate as number) * 100).toFixed(2)}%</div>
    },
  },
  {
    accessorKey: 'totalRecentRuns',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Total Recent Runs" />,
    cell: ({ row }) => {
      const testCaseMetrics = row.original
      return <div>{testCaseMetrics.totalRecentRuns}</div>
    },
  },
  {
    accessorKey: 'failedRecentRuns',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Failed Recent Runs" />,
    cell: ({ row }) => {
      const testCaseMetrics = row.original
      return <div>{testCaseMetrics.failedRecentRuns}</div>
    },
  },
  {
    accessorKey: 'lastExecutedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Last Executed At" />,
    cell: ({ row }) => {
      const testCaseMetrics = row.original
      return <DateTimeCell value={testCaseMetrics.lastExecutedAt} />
    },
  },
  {
    accessorKey: 'lastFailedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Last Failed At" />,
    cell: ({ row }) => {
      const testCaseMetrics = row.original
      return <DateTimeCell value={testCaseMetrics.lastFailedAt} />
    },
  },
  {
    accessorKey: 'lastPassedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Last Passed At" />,
    cell: ({ row }) => {
      const testCaseMetrics = row.original
      return <DateTimeCell value={testCaseMetrics.lastPassedAt} />
    },
  },
  {
    id: 'actions',
    cell: ({ row }) => {
      const testCaseId = row.original.testCaseId
      return (
        <TableActions
          deleteSubject="test scenario"
          deleteActionText="Delete test scenario"
          rowName={row.original.testCase.title}
          deleteNote={KEEPS_PAST_RUNS}
          modifyLink={withProjectScope(
            `/test-cases/modify/${encodeURIComponent(testCaseId)}`,
            row.original.testCase.targetProjectId,
          )}
          deleteHandler={() => deleteTestCaseAction([testCaseId])}
        />
      )
    },
  },
]
