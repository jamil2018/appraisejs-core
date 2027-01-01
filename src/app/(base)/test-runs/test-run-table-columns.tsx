'use client'

import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { ColumnDef } from '@tanstack/react-table'
import { createDataTableSelectionColumn } from '@/components/ui/data-table-selection-column'
import TableActions from '@/components/table/table-actions'
import { BrowserEngine, Tag, TagType, TestRun, TestRunStatus } from '@prisma/client'
import { cancelTestRunAction, deleteTestRunAction } from '@/actions/test-run/test-run-actions'
import { DateTimeCell, TagBadgesCell } from '@/components/table/table-cells'
import { Badge } from '@/components/ui/badge'
import { Compass, Flame } from 'lucide-react'
import { TestRunResultBadge, TestRunStatusBadge } from '@/components/test-run/test-run-report-badges'
import { getEvidenceHealthMeta } from '@/components/test-run/test-run-details-helpers'
import type { RunSummary } from '@/components/test-run/test-run-details-types'
import { moduleExecutionHref } from '@/lib/module-execution-location'

const BrowserEngineIcon = {
  [BrowserEngine.CHROMIUM]: (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
    >
      <path d="M10.88 21.94 15.46 14" />
      <path d="M21.17 8H12" />
      <path d="M3.95 6.06 8.54 14" />
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="4" />
    </svg>
  ),
  [BrowserEngine.FIREFOX]: <Flame className="size-4" />,
  [BrowserEngine.WEBKIT]: <Compass className="size-4" />,
}

export type TestRunRow = TestRun & {
  runSummary?: RunSummary
  testCaseCount: number
  tags: Pick<Tag, 'id' | 'name' | 'type'>[]
  environment: { name: string }
}

function RunStatus({ run }: { run: TestRunRow }) {
  return run.runSummary?.ownershipUnconfirmed ? (
    <span className="text-sm text-warning">Live status unconfirmed</span>
  ) : (
    <TestRunStatusBadge status={run.status} neverStarted={run.runSummary?.neverStarted} />
  )
}

export const testRunTableCols = (
  moduleId?: string,
  filter?: string,
  q?: string,
  cursor?: string,
): ColumnDef<TestRunRow>[] => [
  createDataTableSelectionColumn<TestRunRow>(row => row.name),
  {
    accessorKey: 'name',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
    cell: ({ row }) => (
      <div className="w-36 whitespace-normal [@container_table_(min-width:36rem)]:w-48 [@container_table_(min-width:56rem)]:w-auto [@container_table_(min-width:56rem)]:min-w-48">
        <div className="font-medium [overflow-wrap:anywhere]">{row.original.name}</div>
        {/* Narrow tables scroll the Status column out of view. Wider ones already show it. */}
        <div className="my-1 [@container_table_(min-width:31rem)]:hidden">
          <RunStatus run={row.original} />
        </div>
        <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {row.original.runSummary?.attempt ? `Attempt ${row.original.runSummary.attempt.id}` : 'No recorded attempt'}
        </div>
      </div>
    ),
  },
  {
    accessorKey: 'runId',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Run ID" />,
  },
  {
    accessorKey: 'result',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Result" />,
    cell: ({ row }) =>
      row.original.runSummary?.neverStarted ? 'Checks didn’t run' : <TestRunResultBadge result={row.original.result} />,
  },
  {
    accessorKey: 'status',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
    cell: ({ row }) => <RunStatus run={row.original} />,
  },
  {
    accessorKey: 'evidenceHealth',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Recorded evidence" />,
    cell: ({ row }) => {
      const meta = getEvidenceHealthMeta(
        row.original.evidenceHealth,
        row.original.status,
        row.original.runSummary?.neverStarted,
      )
      const Icon = meta.icon
      return (
        <Badge className={`${meta.badgeClassName ?? ''} w-full text-center`}>
          <Icon className="mr-1 size-4" />
          <span>{meta.label}</span>
        </Badge>
      )
    },
  },
  {
    accessorKey: 'testCaseCount',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Test Scenarios" />,
    cell: ({ row }) => {
      return <div>{row.original.testCaseCount}</div>
    },
  },
  {
    accessorKey: 'testWorkersCount',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Requested test workers" />,
  },
  {
    accessorKey: 'browserEngine',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Browser Engine" />,
    cell: ({ row }) => {
      const browserEngine = row.original.browserEngine
      return (
        <Badge variant="outline" className="w-fit gap-1">
          <span className="mr-2">{BrowserEngineIcon[browserEngine]}</span>
          <span>{browserEngine.charAt(0).toUpperCase() + browserEngine.slice(1).toLowerCase()}</span>
        </Badge>
      )
    },
  },
  {
    id: 'environment_name',
    accessorFn: run => run.runSummary?.target ?? run.environment.name,
    header: ({ column }) => <DataTableColumnHeader column={column} title="Target" />,
    cell: ({ getValue }) => <div className="min-w-36">{getValue<string>()}</div>,
  },
  {
    accessorKey: 'tags',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Tags" />,
    cell: ({ row }) => {
      const tags = row.original.tags
      const filterTags = tags.filter(tag => tag.type === TagType.FILTER)
      return <TagBadgesCell tags={filterTags} />
    },
  },
  {
    accessorKey: 'startedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Started At" />,
    cell: ({ row }) => {
      return <DateTimeCell value={row.original.startedAt} />
    },
  },
  {
    accessorKey: 'completedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Completed At" />,
    cell: ({ row }) => {
      return <DateTimeCell value={row.original.completedAt} />
    },
  },
  {
    id: 'actions',
    cell: ({ row }) => {
      const testRunData = row.original
      return (
        <div>
          <TableActions
            rowName={testRunData.name}
            viewLink={moduleExecutionHref(
              `/test-runs/${encodeURIComponent(testRunData.id)}`,
              testRunData.targetProjectId,
              moduleId,
              { filter, q, cursor },
            )}
            deleteHandler={() => deleteTestRunAction([testRunData.id])}
            cancelHandler={() => cancelTestRunAction(testRunData.runId)}
            showCancelButton={
              testRunData.status === TestRunStatus.RUNNING ||
              testRunData.status === TestRunStatus.QUEUED ||
              testRunData.status === TestRunStatus.CANCELLING
            }
            cancelButtonDisabled={testRunData.status === TestRunStatus.CANCELLING}
            deleteButtonDisabled={
              testRunData.status === TestRunStatus.CANCELLING || testRunData.status === TestRunStatus.RUNNING
            }
          />
        </div>
      )
    },
  },
]
