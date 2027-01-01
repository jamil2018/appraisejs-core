import type { Prisma } from '@prisma/client'

const runRelations = { environment: true, tags: true } as const
const caseRun = {
  include: {
    testCase: { include: { tags: true } },
    testSuite: true,
  },
} satisfies Prisma.TestRunTestCaseDefaultArgs
const scenarioExecution = {
  tags: true,
  steps: { orderBy: { order: 'asc' } },
  hooks: true,
} satisfies Prisma.ReportScenarioInclude

/** Only what the Reports table renders; the deep case graph belongs to the report detail page. */
export const reportListInclude = {
  testRun: { include: runRelations },
  _count: { select: { testCases: true } },
} satisfies Prisma.ReportInclude

export const reportDetailInclude = {
  testRun: {
    include: {
      ...runRelations,
      runtimeCapsule: { select: { id: true } },
      engineNativeQualification: { select: { id: true, status: true } },
    },
  },
  features: { include: { tags: true, scenarios: { include: scenarioExecution } } },
  testCases: {
    include: {
      testRunTestCase: caseRun,
      reportScenario: { include: { reportFeature: true, ...scenarioExecution } },
    },
  },
} satisfies Prisma.ReportInclude

export type ReportWithRelations = Prisma.ReportGetPayload<{ include: typeof reportListInclude }>
export type ReportDetailWithRelations = Prisma.ReportGetPayload<{ include: typeof reportDetailInclude }>
