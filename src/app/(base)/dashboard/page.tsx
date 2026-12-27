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
import prisma from '@/config/db-config'

export const metadata: Metadata = {
  title: 'Dashboard',
  description: 'Check metrics, entity states, execution health, and quick actions.',
}

export const dynamic = 'force-dynamic'

const Dashboard = async ({ searchParams }: { searchParams: Promise<{ project?: string }> }) => {
  const { project } = await searchParams
  const activeProject = await requireActiveProject(project)
  const [entityMetrics, metrics, testSuiteExecutionData, unfinishedJourney, environment] = await Promise.all([
    getEntityMetrics(activeProject.id),
    getDashboardMetrics(activeProject.id),
    getTestSuiteExecutionData(activeProject.id),
    prisma.qualityJourney.findFirst({
      where: { targetProjectId: activeProject.id, status: { in: ['ACTIVE', 'PAUSED'] }, stage: { not: 'CLOSED' } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: { id: true },
    }),
    prisma.environment.findFirst({
      where: { targetProjectId: activeProject.id, archivedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { baseUrl: true },
    }),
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
      <DashboardStartPanel
        entityMetrics={entityMetrics}
        projectId={activeProject.id}
        unfinishedJourneyId={unfinishedJourney?.id}
        firstTestAddress={environment?.baseUrl}
      />

      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-2" id="dashboard-content">
        <section aria-label="Execution health" className="min-w-0 space-y-4">
          <AppDrawer
            projectId={activeProject.id}
            metrics={metrics}
            title="Attention Needed"
            hasExecutionEvidence={entityMetrics.completedTestRunsCount > 0}
          />
          <ExecutionHealthPanel
            featureData={testSuiteExecutionData}
            createRunHref={testSuitesCount > 0 ? withProjectScope('/test-runs/create', activeProject.id) : undefined}
          />
        </section>
        <section aria-label="Workspace inventory and actions" className="min-w-0 space-y-4">
          <DataCardGrid>
            <DataCard
              title="Test scenarios"
              value={testCasesCount}
              link={withProjectScope('/test-cases', activeProject.id)}
            />
            <DataCard
              title="Test suites"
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
          <QuickActionsDrawer projectId={activeProject.id} showJourneyAction={false} />
        </section>
      </div>
    </div>
  )
}

export default Dashboard
