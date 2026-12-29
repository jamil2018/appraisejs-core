'use client'

import { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { namedResourceColumns } from '@/components/table/named-resource-columns'
import { DataTableColumnHeader } from '@/components/ui/data-table-column-header'
import { TestSuite, Tag, TestCase, Module } from '@prisma/client'

import { deleteTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { Badge } from '@/components/ui/badge'
import { getFilterTags, getIdentifierTagByPrefix } from '@/lib/tag-filters'

export const testSuiteTableCols = namedResourceColumns<
  TestSuite & { tags?: Tag[]; module: Module; testCases: TestCase[] }
>(
  '/test-suites',
  deleteTestSuiteAction,
  [
    {
      accessorKey: 'description',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Description" />,
    },
    {
      accessorKey: 'module.name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Module" />,
      cell: ({ row }) => {
        const testSuite = row.original
        return <Badge variant="outline">{testSuite.module.name}</Badge>
      },
    },
    {
      accessorKey: 'testCases.length',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Total Test Scenarios" />,
      cell: ({ row }) => {
        const testSuite = row.original
        return <div>{testSuite.testCases.length}</div>
      },
    },
    {
      accessorKey: 'tags',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Tags" />,
      cell: ({ row }) => {
        const testSuite = row.original
        const tags = getFilterTags(testSuite.tags ?? [])
        const identifierMissing = !getIdentifierTagByPrefix(testSuite.tags ?? [], 'ts_')
        return (
          <div className="flex min-w-44 max-w-72 flex-wrap gap-1">
            {identifierMissing && <Badge variant="outline">Suite identifier missing</Badge>}
            {tags.map(tag => (
              <Badge key={tag.id}>{tag.name}</Badge>
            ))}
            {!identifierMissing && tags.length === 0 && '-'}
          </div>
        )
      },
    },
  ],
  KEEPS_PAST_RUNS,
)
