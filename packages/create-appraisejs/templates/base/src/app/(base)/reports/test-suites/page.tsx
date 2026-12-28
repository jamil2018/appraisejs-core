import { BackLink } from '@/components/navigation/back-link'
import { withProjectScope } from '@/lib/project-scope'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Suspense } from 'react'
import DataTableSkeleton from '@/components/loading-skeleton/data-table/data-table-skeleton'
import { Metadata } from 'next'
import TestSuitesMetricTable from './test-suites-metric-table'
import { requireActiveProject } from '@/lib/active-project'

export const metadata: Metadata = {
  title: 'Test Suites Metrics Report',
  description: 'Manage test suites report for identifying test suites that are not executed recently',
}

const TestSuitesMetricsReport = async ({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string; project?: string }>
}) => {
  const resolvedSearchParams = await searchParams
  const filter = resolvedSearchParams?.filter as 'notExecutedRecently' | undefined
  const project = await requireActiveProject(resolvedSearchParams.project)

  return (
    <>
      <div className="mb-4">
        <BackLink href={withProjectScope('/dashboard', project.id)}>Back to dashboard</BackLink>
        <PageHeader>Test Suites Report</PageHeader>
        <HeaderSubtitle>
          Suites with no recorded execution in the last {RECENT_PERIOD_DAYS} days, including suites that have never run.
        </HeaderSubtitle>
      </div>
      <Suspense fallback={<DataTableSkeleton />}>
        <TestSuitesMetricTable filter={filter || 'notExecutedRecently'} projectId={project.id} />
      </Suspense>
    </>
  )
}

export default TestSuitesMetricsReport
