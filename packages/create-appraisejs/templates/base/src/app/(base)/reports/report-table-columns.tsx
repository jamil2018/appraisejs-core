'use client'

import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { TagType } from '@prisma/client'
import { ColumnDef } from '@tanstack/react-table'

import { NameCell, TagBadgesCell } from '@/components/table/table-cells'
import { Button } from '@/components/ui/button'
import { Eye } from 'lucide-react'
import Link from 'next/link'
import { formatDuration } from './report-detail-helpers'
import type { ReportWithRelations } from '@/types/report'
import { TestRunResultBadge, TestRunStatusBadge } from '@/components/test-run/test-run-report-badges'
import { moduleExecutionHref } from '@/lib/module-execution-location'

export const reportTableCols = (moduleId?: string, q?: string): ColumnDef<ReportWithRelations>[] => [
  {
    id: 'testRunName',
    accessorFn: row => row.testRun.name || '',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Run" />,
    cell: ({ row }) => {
      return <NameCell>{row.original.testRun.name}</NameCell>
    },
  },
  {
    id: 'testRunResult',
    accessorFn: row => row.testRun.result || '',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Result" />,
    cell: ({ row }) => {
      return <TestRunResultBadge result={row.original.testRun.result} />
    },
  },
  {
    id: 'testRunStatus',
    accessorFn: row => row.testRun.status || '',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
    cell: ({ row }) => {
      return <TestRunStatusBadge status={row.original.testRun.status} />
    },
  },
  {
    id: 'tags',
    accessorFn: row => {
      const tags = row.testRun.tags || []
      return tags.map(tag => tag.name).join(' ')
    },
    header: ({ column }) => <DataTableColumnHeader column={column} title="Tags" />,
    cell: ({ row }) => {
      const tags = row.original.testRun.tags.filter(tag => tag.type === TagType.FILTER) || []
      return <TagBadgesCell tags={tags} />
    },
  },
  {
    id: 'environment',
    accessorFn: row => row.testRun.environment?.name || '',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Environment" />,
    cell: ({ row }) => {
      return <div>{row.original.testRun.environment.name}</div>
    },
  },
  {
    id: 'duration',
    accessorFn: row => {
      const testRun = row.testRun
      if (!testRun.completedAt) return 0
      return testRun.completedAt.getTime() - testRun.startedAt.getTime()
    },
    header: ({ column }) => <DataTableColumnHeader column={column} title="Duration" />,
    cell: ({ row }) => {
      const testRun = row.original.testRun
      return (
        <span className="whitespace-nowrap tabular-nums">{formatDuration(testRun.startedAt, testRun.completedAt)}</span>
      )
    },
  },
  {
    id: 'totalTestCases',
    accessorFn: row => row._count.testCases,
    header: ({ column }) => <DataTableColumnHeader column={column} title="Total Test Scenarios Executed" />,
    cell: ({ row }) => {
      return <div>{row.original._count.testCases}</div>
    },
  },
  {
    id: 'actions',
    cell: ({ row }) => {
      const report = row.original
      return (
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={
            <Link
              href={moduleExecutionHref(
                `/reports/${encodeURIComponent(report.id)}`,
                report.testRun.targetProjectId,
                moduleId,
                { q },
              )}
            />
          }
          aria-label="View"
        >
          <Eye aria-hidden="true" /> View
        </Button>
      )
    },
  },
]
