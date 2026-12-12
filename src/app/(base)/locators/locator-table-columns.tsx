'use client'

import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'

import { deleteLocatorAction } from '@/actions/locator/locator-actions'
import type { LocatorTableRow } from './locator-helpers'

export const locatorTableCols = namedResourceColumns<LocatorTableRow>('/locators', deleteLocatorAction, [
  {
    accessorKey: 'value',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Value" />,
  },
  {
    accessorKey: 'locatorGroup.name',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Locator Group" />,
    cell: ({ row }) => row.original.locatorGroup?.name ?? '-',
  },
])
