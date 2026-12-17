import Link from 'next/link'
import { withProjectScope } from '@/lib/project-scope'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { TestTubes } from 'lucide-react'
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
        <Link
          href={withProjectScope('/dashboard', project.id)}
          className="app-focus mb-2 inline-block rounded-sm text-sm text-muted-foreground hover:text-foreground"
        >
          Back to dashboard
        </Link>
        <PageHeader>
          <span className="flex items-center">
            <TestTubes className="mr-2 size-8 shrink-0" />
            Test Suites Report
          </span>
        </PageHeader>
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
