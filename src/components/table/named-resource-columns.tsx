import type { ColumnDef } from '@tanstack/react-table'

import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { createDataTableSelectionColumn } from '@/components/ui/data-table-selection-column'
import { withProjectScope } from '@/lib/project-scope'
import { formatDateTime } from '@/lib/utils'
import type { ActionResponse } from '@/types/form/actionHandler'

import TableActions from './table-actions'

type NamedResource = {
  id: string
  name: string
  targetProjectId: string
  createdAt: Date
  updatedAt: Date
}

export function namedResourceColumns<Row extends NamedResource>(
  collectionPath: string,
  deleteRows: (ids: string[]) => Promise<ActionResponse>,
  resourceColumns: ColumnDef<Row>[],
): ColumnDef<Row>[] {
  return [
    createDataTableSelectionColumn<Row>(row => row.name),
    {
      accessorKey: 'name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
    },
    ...resourceColumns,
    {
      accessorKey: 'createdAt',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Created At" />,
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: 'updatedAt',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Updated At" />,
      cell: ({ row }) => formatDateTime(row.original.updatedAt),
    },
    {
      id: 'actions',
      cell: ({ row: { original } }) => (
        <TableActions
          rowName={original.name}
          modifyLink={withProjectScope(`${collectionPath}/modify/${original.id}`, original.targetProjectId)}
          deleteHandler={() => deleteRows([original.id])}
        />
      ),
    },
  ]
}
