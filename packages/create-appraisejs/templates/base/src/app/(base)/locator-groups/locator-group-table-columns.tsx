'use client'

import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'

import { LocatorGroup, Module } from '@prisma/client'
import { deleteLocatorGroupAction } from '@/actions/locator-groups/locator-group-actions'
import { Badge } from '@/components/ui/badge'

export const locatorGroupTableCols = namedResourceColumns<LocatorGroup & { module: Module }>(
  '/locator-groups',
  deleteLocatorGroupAction,
  [
    {
      accessorKey: 'module.name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Module" />,
      cell: ({ row }) => {
        const locatorGroup = row.original
        return <Badge variant="outline">{locatorGroup.module?.name}</Badge>
      },
    },
    {
      accessorKey: 'route',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Route" />,
    },
  ],
)
