'use client'

import { MessagesSquare, Network } from 'lucide-react'
import Link from 'next/link'

import { deleteTestCaseAction } from '@/actions/test-case/test-case-actions'
import { testCaseDataColumns, testCaseSelectionColumn } from '@/components/test-case/test-case-columns'
import TableActions, { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { conversationContextHref } from '@/lib/conversation/chat-context'
import { journeyRecordBriefHref } from '@/lib/quality-journey/record-context'
import { withProjectScope } from '@/lib/project-scope'
import { TestCasePickerRow } from '@/types/test-case-picker'
import { ColumnDef } from '@tanstack/react-table'

export const testCaseTableCols: ColumnDef<TestCasePickerRow>[] = [
  testCaseSelectionColumn,
  ...testCaseDataColumns,
  {
    id: 'actions',
    cell: ({ row }) => {
      const testCase = row.original

      return (
        <TableActions
          rowName={testCase.title}
          deleteNote={KEEPS_PAST_RUNS}
          viewLink={withProjectScope('/test-cases/' + encodeURIComponent(testCase.id), testCase.targetProjectId)}
          viewActionText="Open scenario"
          modifyLink={withProjectScope(
            '/test-cases/modify/' + encodeURIComponent(testCase.id),
            testCase.targetProjectId,
          )}
          deleteHandler={() => deleteTestCaseAction([testCase.id])}
        >
          {testCase.targetProjectId && (
            <DropdownMenuItem
              render={
                <Link
                  href={withProjectScope(
                    '/test-cases/' + encodeURIComponent(testCase.id) + '?view=flow',
                    testCase.targetProjectId,
                  )}
                />
              }
              nativeButton={false}
            >
              <Network aria-hidden="true" /> View flow
            </DropdownMenuItem>
          )}
          {testCase.targetProjectId && (
            <DropdownMenuItem
              render={
                <Link href={journeyRecordBriefHref(testCase.targetProjectId, { kind: 'test-case', id: testCase.id })} />
              }
              nativeButton={false}
            >
              <MessagesSquare aria-hidden="true" /> Use in a Journey
            </DropdownMenuItem>
          )}
          {testCase.targetProjectId && (
            <DropdownMenuItem
              render={
                <Link
                  href={conversationContextHref(testCase.targetProjectId, { kind: 'test-case', id: testCase.id })}
                />
              }
              nativeButton={false}
            >
              <MessagesSquare aria-hidden="true" /> Discuss in chat
            </DropdownMenuItem>
          )}
        </TableActions>
      )
    },
  },
]
