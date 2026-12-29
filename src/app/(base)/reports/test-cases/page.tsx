import { BackLink } from '@/components/navigation/back-link'
import { withProjectScope } from '@/lib/project-scope'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Suspense } from 'react'
import DataTableSkeleton from '@/components/loading-skeleton/data-table/data-table-skeleton'
import type { Metadata } from 'next'
import TestCasesMetricTable from './test-cases-metric-table'
import { requireActiveProject } from '@/lib/active-project'

type ReportProps = { searchParams: Promise<{ filter?: string; project?: string }> }
function reportTitle(filter?: string) {
  return filter === 'flaky' ? 'Flaky Test Scenarios Report' : 'Failing Test Scenarios Report'
}
export async function generateMetadata({ searchParams }: ReportProps): Promise<Metadata> {
  return { title: reportTitle((await searchParams).filter) }
}

const TestCasesMetricsReport = async ({ searchParams }: ReportProps) => {
  const resolvedSearchParams = await searchParams
  const filter = resolvedSearchParams.filter === 'flaky' ? 'flaky' : 'repeatedlyFailing'
  const project = await requireActiveProject(resolvedSearchParams.project)

  return (
    <>
      <div className="mb-4">
        <BackLink href={withProjectScope('/dashboard', project.id)}>Back to dashboard</BackLink>
        <PageHeader>{reportTitle(filter)}</PageHeader>
        <HeaderSubtitle>
          {filter === 'flaky'
            ? 'Test scenarios that failed, passed and failed again in the last 7 days. A test scenario that broke and stayed broken is not listed.'
            : 'Test scenarios flagged for repeated failures. Check the consecutive failure count for each test scenario.'}
        </HeaderSubtitle>
      </div>
      <Suspense fallback={<DataTableSkeleton />}>
        <TestCasesMetricTable filter={filter} projectId={project.id} />
      </Suspense>
    </>
  )
}

export default TestCasesMetricsReport
