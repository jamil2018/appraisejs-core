import Link from 'next/link'
import { withProjectScope } from '@/lib/project-scope'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Code } from 'lucide-react'
import { Suspense } from 'react'
import DataTableSkeleton from '@/components/loading-skeleton/data-table/data-table-skeleton'
import type { Metadata } from 'next'
import TestCasesMetricTable from './test-cases-metric-table'
import { requireActiveProject } from '@/lib/active-project'

type ReportProps = { searchParams: Promise<{ filter?: string; project?: string }> }
function reportTitle(filter?: string) {
  return filter === 'flaky' ? 'Flaky Test Cases Report' : 'Failing Test Cases Report'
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
        <Link
          href={withProjectScope('/dashboard', project.id)}
          className="app-focus mb-2 inline-block rounded-sm text-sm text-muted-foreground hover:text-foreground"
        >
          Back to dashboard
        </Link>
        <PageHeader>
          <span className="flex items-center">
            <Code className="mr-2 size-8 shrink-0" />
            {reportTitle(filter)}
          </span>
        </PageHeader>
        <HeaderSubtitle>
          {filter === 'flaky'
            ? 'Cases that failed, passed and failed again in the last 7 days. A case that broke and stayed broken is not listed.'
            : 'Cases flagged for repeated failures. Check the consecutive failure count for each case.'}
        </HeaderSubtitle>
      </div>
      <Suspense fallback={<DataTableSkeleton />}>
        <TestCasesMetricTable filter={filter} projectId={project.id} />
      </Suspense>
    </>
  )
}

export default TestCasesMetricsReport
