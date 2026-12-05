import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import AppDrawer from '../../(dashboard-components)/app-drawer'
import {
  getDashboardMetrics,
  getEntityMetrics,
  getTestSuiteExecutionData,
} from '@/services/dashboard/dashboard-service'
import QuickActionsDrawer from '../../(dashboard-components)/quick-actions-drawer'
import DataCard from '../../(dashboard-components)/data-card'
import OngoingTestRunsCard from '../../(dashboard-components)/ongoing-test-runs-card'
import { DataCardGrid } from '../../(dashboard-components)/data-card-grid'
import { ExecutionHealthPanel } from '../../(dashboard-components)/execution-health-panel'
import { LayoutDashboard } from 'lucide-react'
import { requireActiveProject } from '@/lib/active-project'
import { DashboardStartPanel } from '../../(dashboard-components)/dashboard-start-panel'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Appraise | Dashboard',
  description: 'Check metrics, entity states, execution health, and quick actions.',
}

export const dynamic = 'force-dynamic'

const Dashboard = async ({ searchParams }: { searchParams: Promise<{ project?: string }> }) => {
  const { project } = await searchParams
  const activeProject = await requireActiveProject(project)
  const [entityMetrics, metrics, testSuiteExecutionData] = await Promise.all([
    getEntityMetrics(activeProject.id),
    getDashboardMetrics(activeProject.id),
    getTestSuiteExecutionData(activeProject.id),
  ])
  const { testCasesCount, testSuitesCount, runningTestRunsCount } = entityMetrics

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <PageHeader>
          <span className="flex items-center gap-3">
            <LayoutDashboard aria-hidden="true" className="size-7 text-primary" strokeWidth={2.2} />
            Dashboard
          </span>
        </PageHeader>
        <HeaderSubtitle>Review recent execution and quality work for {activeProject.displayName}.</HeaderSubtitle>
      </div>

      <nav aria-label="Project execution" className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={withProjectScope('/test-runs', activeProject.id)} />}
        >
          All project runs
        </Button>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={withProjectScope('/reports', activeProject.id)} />}
        >
          All project reports
        </Button>
      </nav>
      <DashboardStartPanel entityMetrics={entityMetrics} projectId={activeProject.id} />

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.8fr)_minmax(18rem,1fr)]" id="dashboard-content">
        <div className="grid min-w-0 gap-4">
          <div className="grid min-w-0 items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
            <AppDrawer
              projectId={activeProject.id}
              metrics={metrics}
              title="Attention Needed"
              hasExecutionEvidence={entityMetrics.completedTestRunsCount > 0}
            />
            <DataCardGrid>
              <DataCard
                title="Test Cases"
                value={testCasesCount}
                link={withProjectScope('/test-cases', activeProject.id)}
              />
              <DataCard
                title="Test Suites"
                value={testSuitesCount}
                link={withProjectScope('/test-suites', activeProject.id)}
              />
              <OngoingTestRunsCard
                key={activeProject.id}
                initialCount={runningTestRunsCount}
                link={withProjectScope('/test-runs', activeProject.id)}
                projectId={activeProject.id}
              />
            </DataCardGrid>
          </div>
          <QuickActionsDrawer projectId={activeProject.id} showJourneyAction={false} />
        </div>
        <ExecutionHealthPanel featureData={testSuiteExecutionData} />
      </div>
    </div>
  )
}

export default Dashboard
