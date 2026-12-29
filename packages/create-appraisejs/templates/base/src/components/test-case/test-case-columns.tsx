'use client'

import { DateTimeCell, NameCell, TagBadgesCell } from '@/components/table/table-cells'
import { Badge } from '@/components/ui/badge'
import { createDataTableSelectionColumn } from '@/components/ui/data-table-selection-column'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { TestCasePickerRow } from '@/types/test-case-picker'
import { ColumnDef } from '@tanstack/react-table'

export const testCaseDataColumns: ColumnDef<TestCasePickerRow>[] = [
  {
    accessorKey: 'title',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Title" />,
    cell: ({ row }) => (
      <NameCell>
        <span>{row.original.title}</span>
        {row.original.outsideJourneys && (
          <Badge variant="outline" className="ml-2">
            Not reviewed
          </Badge>
        )}
      </NameCell>
    ),
  },
  {
    accessorKey: 'description',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Description" />,
    cell: ({ row }) => (
      <div className="min-w-40 max-w-xl whitespace-normal text-sm text-muted-foreground">
        {row.original.description?.trim() || '-'}
      </div>
    ),
  },
  {
    accessorKey: 'tags',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Tags" />,
    cell: ({ row }) => <TagBadgesCell tags={row.original.tags ?? []} />,
  },
  {
    accessorKey: 'steps',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Steps" />,
    cell: ({ row }) => <div>{row.original.steps.length}</div>,
  },
  {
    accessorKey: 'createdAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Created At" />,
    cell: ({ row }) => <DateTimeCell value={row.original.createdAt} />,
  },
  {
    accessorKey: 'updatedAt',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Updated At" />,
    cell: ({ row }) => <DateTimeCell value={row.original.updatedAt} />,
  },
]

export const testCaseSelectionColumn = createDataTableSelectionColumn<TestCasePickerRow>(row => row.title)

export const testCasePickerColumns: ColumnDef<TestCasePickerRow>[] = [testCaseSelectionColumn, ...testCaseDataColumns]
