import prisma from '@/config/db-config'

/** Saved report rows are discovery aids. Evidence verification happens at the exact-step read. */
export async function findLinkedReportSteps(targetProjectId: string, reportId: string, query: string) {
  const report = await prisma.report.findFirst({
    where: { id: reportId, targetProjectId, testRun: { targetProjectId } },
    select: { id: true, testRunId: true },
  })
  if (!report) return null
  return prisma.reportStep.findMany({
    where: {
      hidden: false,
      name: { contains: query },
      reportScenario: {
        reportFeature: { reportId: report.id },
        reportTestCases: { some: { reportId: report.id, testRunTestCase: { testRunId: report.testRunId } } },
      },
    },
    orderBy: [{ reportScenarioId: 'asc' }, { order: 'asc' }, { id: 'asc' }],
    take: 6,
    select: { id: true, name: true },
  })
}
