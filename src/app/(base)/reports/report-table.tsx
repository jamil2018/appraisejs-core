'use client'

import { useMemo } from 'react'
import { DataTable } from '@/components/ui/data-table'
import { reportTableCols } from './report-table-columns'
import type { ReportWithRelations } from '@/types/report'

interface ReportTableProps {
  reports: ReportWithRelations[]
  moduleId?: string
  q?: string
  searchToolbar?: React.ReactNode
}

const ReportTable = ({ reports, moduleId, q, searchToolbar }: ReportTableProps) => {
  const columns = useMemo(() => reportTableCols(moduleId, q), [moduleId, q])
  const viewKey = `reports:${reports[0].testRun.targetProjectId}:${moduleId ?? 'project'}`
  return (
    <>
      <DataTable
        tableLabel="Run reports"
        columns={columns}
        data={reports}
        filterColumn="testRunName"
        filterPlaceholder="Search reports"
        searchToolbar={searchToolbar}
        pinRowActions
        showSelectedRows={false}
        density="compact"
        initialColumnVisibility={{ tags: false, totalTestCases: false }}
        key={viewKey}
        viewKey={viewKey}
      />
    </>
  )
}

export default ReportTable
