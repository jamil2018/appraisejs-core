'use client'

import { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { deleteModuleAction } from '@/actions/modules/module-actions'
import { buildModulePath } from '@/lib/path-helpers/module-path'

import { type ModuleTableRow } from './module-helpers'

export const moduleTableCols = namedResourceColumns<ModuleTableRow>(
  '/modules',
  deleteModuleAction,
  [
    {
      accessorKey: 'parent.name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Parent" />,
      cell: ({ row }) => {
        const parent = row.original.parent
        return parent?.name ?? <span className="text-muted-foreground">Top level</span>
      },
    },
    {
      id: 'path',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Path" />,
      cell: ({ row, table }) => {
        const path = buildModulePath(table.options.data, row.original)
        return <div className="font-mono text-xs [overflow-wrap:anywhere]">{path}</div>
      },
    },
  ],
  KEEPS_PAST_RUNS,
)
