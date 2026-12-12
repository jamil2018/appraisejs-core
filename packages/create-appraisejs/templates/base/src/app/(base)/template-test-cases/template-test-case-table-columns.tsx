'use client'

import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { TemplateTestCase, TemplateTestCaseStep } from '@prisma/client'

import { deleteTemplateTestCaseAction } from '@/actions/template-test-case/template-test-case-actions'

export const templateTestCaseTableCols = namedResourceColumns<TemplateTestCase & { steps: TemplateTestCaseStep[] }>(
  '/template-test-cases',
  deleteTemplateTestCaseAction,
  [
    {
      accessorKey: 'description',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Description" />,
    },
    {
      accessorKey: 'steps',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Steps" />,
      cell: ({ row }) => {
        const templateTestCase = row.original
        return <div>{templateTestCase.steps.length}</div>
      },
    },
  ],
)
