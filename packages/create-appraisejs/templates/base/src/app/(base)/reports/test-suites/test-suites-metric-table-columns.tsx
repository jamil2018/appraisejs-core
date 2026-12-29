'use client'

import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { ColumnDef } from '@tanstack/react-table'
import TableActions, { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { Tag, TestCase, TestSuite, TestSuiteMetrics } from '@prisma/client'
import { DateTimeCell, NameCell } from '@/components/table/table-cells'
import { createDataTableSelectionColumn } from '@/components/ui/data-table-selection-column'
import { deleteTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { withProjectScope } from '@/lib/project-scope'

export const testSuitesMetricTableCols: ColumnDef<
  TestSuiteMetrics & { testSuite: TestSuite & { tags: Tag[]; testCases: TestCase[] } }
>[] = [
  createDataTableSelectionColumn<TestSuiteMetrics & { testSuite: TestSuite & { tags: Tag[]; testCases: TestCase[] } }>(
    row => row.testSuite.name,
  ),
  {
    id: 'testSuite.name',
    accessorKey: 'testSuite.name',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Test Suite Name" />,
    cell: ({ row }) => {
      const testSuite = row.original.testSuite
      return <NameCell>{testSuite.name}</NameCell>
    },
  },
  {
    accessorKey: 'testSuite.description',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Test Suite Description" />,
    cell: ({ row }) => {
      const testSuite = row.original.testSuite
      return <div>{testSuite.description}</div>
    },
  },
  {
    accessorKey: 'testSuite.testCases.length',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Total Test Scenarios" />,
    cell: ({ row }) => {
      const testSuite = row.original.testSuite
      return <div>{testSuite.testCases.length}</div>
    },
  },
  {
    accessorKey: 'lastExecutedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Last Executed At" />,
    cell: ({ row }) => {
      const testSuiteMetrics = row.original
      return <DateTimeCell value={testSuiteMetrics.lastExecutedAt} />
    },
  },
  {
    id: 'actions',
    cell: ({ row }) => {
      const testSuite = row.original.testSuite
      return (
        <TableActions
          deleteSubject="test suite"
          deleteActionText="Delete test suite"
          rowName={testSuite.name}
          deleteNote={KEEPS_PAST_RUNS}
          modifyLink={withProjectScope(
            `/test-suites/modify/${encodeURIComponent(testSuite.id)}`,
            testSuite.targetProjectId,
          )}
          deleteHandler={() => deleteTestSuiteAction([testSuite.id])}
        />
      )
    },
  },
]
