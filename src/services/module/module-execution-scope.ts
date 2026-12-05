import { notFound } from 'next/navigation'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { isSharedResourceId } from '@/lib/quality-journey/shared-resource-contract'

export async function requireExecutionModule(projectId: string, moduleId: unknown, client: PrismaClient = prisma) {
  if (moduleId === undefined) return undefined
  if (!isSharedResourceId(moduleId)) notFound()
  const selectedModule = await client.module.findFirst({
    where: { id: moduleId, targetProjectId: projectId, archivedAt: null },
    select: { id: true, name: true },
  })
  if (!selectedModule) notFound()
  return selectedModule
}

/** Recorded suite attribution wins. Suite-less historical rows use live membership only. */
export function moduleRunWhere(projectId: string, moduleId: string): Prisma.TestRunWhereInput {
  const suite = { targetProjectId: projectId, moduleId, module: { targetProjectId: projectId, archivedAt: null } }
  return {
    targetProjectId: projectId,
    testCases: {
      some: {
        testCase: { targetProjectId: projectId },
        OR: [
          { testSuite: suite },
          {
            testSuiteId: null,
            testCase: { targetProjectId: projectId, TestSuite: { some: { ...suite, archivedAt: null } } },
          },
        ],
      },
    },
  }
}

export function moduleReportWhere(projectId: string, moduleId: string): Prisma.ReportWhereInput {
  return { targetProjectId: projectId, testRun: moduleRunWhere(projectId, moduleId) }
}

export async function requireModuleRun(projectId: string, moduleId: string, runId: string) {
  const match = await prisma.testRun.findFirst({
    where: { AND: [moduleRunWhere(projectId, moduleId), { OR: [{ id: runId }, { runId }] }] },
    select: { id: true },
  })
  if (!match) notFound()
}

export async function requireModuleReport(projectId: string, moduleId: string, reportId: string) {
  const match = await prisma.report.findFirst({
    where: { id: reportId, ...moduleReportWhere(projectId, moduleId) },
    select: { id: true },
  })
  if (!match) notFound()
}
