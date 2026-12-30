import type { ColumnDef } from '@tanstack/react-table'

import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { createDataTableSelectionColumn } from '@/components/ui/data-table-selection-column'
import { withProjectScope } from '@/lib/project-scope'
import type { ActionResponse } from '@/types/form/actionHandler'

import TableActions from './table-actions'
import { DateTimeCell, NameCell } from './table-cells'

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
  deleteNote?: string,
): ColumnDef<Row>[] {
  return [
    createDataTableSelectionColumn<Row>(row => row.name),
    {
      accessorKey: 'name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
      cell: ({ row }) => <NameCell>{row.original.name}</NameCell>,
    },
    ...resourceColumns,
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
    {
      id: 'actions',
      cell: ({ row: { original } }) => (
        <TableActions
          rowName={original.name}
          deleteNote={deleteNote}
          modifyLink={withProjectScope(`${collectionPath}/modify/${original.id}`, original.targetProjectId)}
          deleteHandler={() => deleteRows([original.id])}
        />
      ),
    },
  ]
}
