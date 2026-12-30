import { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { DataTable } from '@/components/ui/data-table'
import { testCasesMetricTableCols } from './test-cases-metric-table-columns'
import { TestCaseMetrics, TestCase, Tag } from '@prisma/client'
import { getAllTestCaseMetricsAction } from '@/actions/reports/report-actions'
import { deleteTestCaseAction } from '@/actions/test-case/test-case-actions'

const TestCasesMetricTable = async ({
  filter,
  projectId,
}: {
  filter: 'repeatedlyFailing' | 'flaky'
  projectId: string
}) => {
  const { data: testCaseMetrics, error: testCaseMetricsError } = await getAllTestCaseMetricsAction(filter)

  if (testCaseMetricsError) {
    return <div>Error: {testCaseMetricsError}</div>
  }

  const rows = testCaseMetrics as (TestCaseMetrics & { testCase: TestCase & { tags: Tag[] } })[]
  return (
    <>
      <DataTable
        tableLabel="Test scenario metrics"
        columns={testCasesMetricTableCols}
        data={rows.map(row => ({ ...row, id: row.testCaseId }))}
        deleteConfirmation="Delete the selected test scenarios from this project? This also removes their metrics."
        filterColumn="testCase.title"
        filterPlaceholder="Filter by name..."
        deleteAction={deleteTestCaseAction}
        deleteNote={KEEPS_PAST_RUNS}
        density="compact"
        viewKey={`report-cases:${projectId}:${filter}`}
      />
    </>
  )
}

export default TestCasesMetricTable
