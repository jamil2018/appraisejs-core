import { KEEPS_PAST_RUNS } from '@/components/table/table-actions'
import { deleteTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { DataTable } from '@/components/ui/data-table'
import { TestCase, Tag, TestSuiteMetrics, TestSuite } from '@prisma/client'
import { getAllTestSuiteMetricsAction } from '@/actions/reports/report-actions'
import { testSuitesMetricTableCols } from './test-suites-metric-table-columns'

const TestSuitesMetricTable = async ({ filter, projectId }: { filter: 'notExecutedRecently'; projectId: string }) => {
  const { data: testSuiteMetrics, error: testSuiteMetricsError } = await getAllTestSuiteMetricsAction(filter)

  if (testSuiteMetricsError) {
    return <div>Error: {testSuiteMetricsError}</div>
  }

  const rows = testSuiteMetrics as (TestSuiteMetrics & {
    testSuite: TestSuite & { tags: Tag[]; testCases: TestCase[] }
  })[]
  return (
    <>
      <DataTable
        tableLabel="Test suite metrics"
        columns={testSuitesMetricTableCols}
        data={rows.map(row => ({ ...row, id: row.testSuiteId }))}
        deleteConfirmation="Delete the selected test suites from this project? This also removes their metrics."
        filterColumn="testSuite.name"
        filterPlaceholder="Filter by name..."
        deleteAction={deleteTestSuiteAction}
        deleteNote={KEEPS_PAST_RUNS}
        density="compact"
        viewKey={`report-suites:${projectId}:${filter}`}
      />
    </>
  )
}

export default TestSuitesMetricTable
