'use client'

import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { deleteModuleAction } from '@/actions/modules/module-actions'
import { buildModulePath } from '@/lib/path-helpers/module-path'

import { type ModuleTableRow } from './module-helpers'

export const moduleTableCols = namedResourceColumns<ModuleTableRow>('/modules', deleteModuleAction, [
  {
    accessorKey: 'parent.name',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Parent" />,
    cell: ({ row }) => {
      const parent = row.original.parent
      return <div>{parent?.name ?? '< root >'}</div>
    },
  },
  {
    id: 'path',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Path" />,
    cell: ({ row, table }) => {
      const path = buildModulePath(table.options.data, row.original)
      return <div className="font-mono text-sm">{path}</div>
    },
  },
])
