'use client'

import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { Tag } from '@prisma/client'

import { deleteTagAction } from '@/actions/tags/tag-actions'

export const tagTableCols = namedResourceColumns<Tag>('/tags', deleteTagAction, [
  {
    accessorKey: 'tagExpression',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Tag Expression" />,
    cell: ({ row }) => <code className="font-mono text-xs [overflow-wrap:anywhere]">{row.original.tagExpression}</code>,
  },
])
