import { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { deleteTestCaseAction } from '@/actions/test-case/test-case-actions'
import { DataTable } from '@/components/ui/data-table'
import type { TestCasePickerRow } from '@/types/test-case-picker'

import { testCaseTableCols } from './test-case-table-columns'

export default function TestCaseTable({ rows }: { rows: TestCasePickerRow[] }) {
  const viewKey = rows[0]?.targetProjectId && `test-cases:${rows[0].targetProjectId}`
  return (
    <DataTable
      key={viewKey}
      viewKey={viewKey}
      tableLabel="Test scenarios"
      columns={testCaseTableCols}
      data={rows}
      filterColumn="title"
      filterPlaceholder="Search test scenarios"
      modifyLink="/test-cases/modify"
      modifyLinkProjectId={rows[0].targetProjectId}
      deleteAction={deleteTestCaseAction}
      deleteNote={KEEPS_PAST_RUNS}
      density="compact"
      initialColumnVisibility={{ description: false, createdAt: false }}
    />
  )
}
