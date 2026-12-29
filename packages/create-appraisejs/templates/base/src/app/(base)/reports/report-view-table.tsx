import { DataTable } from '@/components/ui/data-table'
import { reportViewTableCols } from './report-view-table-columns'
import type { ReportDetailWithRelations } from '@/types/report'

interface ReportViewTableProps {
  report: ReportDetailWithRelations
}

const ReportViewTable = ({ report }: ReportViewTableProps) => {
  // Type guard to validate the data structure
  const isValidReportTestCaseData = (testCases: unknown): testCases is ReportDetailWithRelations['testCases'] => {
    if (!Array.isArray(testCases)) return false
    return testCases.every(
      item => item && typeof item === 'object' && 'id' in item && 'testRunTestCase' in item && 'reportScenario' in item,
    )
  }

  if (!isValidReportTestCaseData(report.testCases)) {
    return <div>Error: Invalid report test scenario data format</div>
  }

  return (
    <>
      <DataTable
        tableLabel="Test outcomes in this run"
        columns={reportViewTableCols}
        data={report.testCases}
        filterColumn="testCaseTitle"
        filterPlaceholder="Filter by test scenario title..."
        showSelectedRows={false}
      />
    </>
  )
}

export default ReportViewTable
