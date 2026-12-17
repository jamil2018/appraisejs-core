import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { withProjectScope } from '@/lib/project-scope'
import { ServiceError } from '@/services/shared/errors'

export type JourneyComposerArtifact = {
  id: string
  title: string
  label?: string
  status?: string
  createdAt?: string
  href: string
}

export type JourneyComposerArtifacts = {
  brief: JourneyComposerArtifact[]
  requirements: JourneyComposerArtifact[]
  scenarios: JourneyComposerArtifact[]
  runs: JourneyComposerArtifact[]
  reports: JourneyComposerArtifact[]
}

const scenarioTitle = z.object({ title: z.string().trim().min(1) })

function readPreview<T>(schema: z.ZodType<T>, json: string) {
  try {
    return schema.safeParse(JSON.parse(json)).data
  } catch {
    return undefined
  }
}

export async function readJourneyComposerArtifacts(
  { journeyId, targetProjectId }: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
): Promise<JourneyComposerArtifacts> {
  const journey = await client.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId },
    select: {
      revisions: {
        orderBy: { revision: 'asc' },
        take: 1,
        select: { id: true },
      },
      analysisRevisions: {
        where: { targetProjectId, artifact: { targetProjectId, journeyId } },
        orderBy: { revision: 'desc' },
        select: {
          id: true,
          revision: true,
          publication: { select: { id: true } },
          decision: { select: { decision: true } },
        },
      },
      scenarioPortfolioRevisions: {
        where: { targetProjectId },
        orderBy: { revision: 'desc' },
        select: {
          id: true,
          revision: true,
          status: true,
          scenarios: {
            orderBy: { stableScenarioId: 'asc' },
            select: {
              id: true,
              stableScenarioId: true,
              scenarioRevisionId: true,
              contentHash: true,
              behavioralIntentJson: true,
              decisions: { select: { decision: true } },
              automationMaterializations: {
                where: { targetProjectId, journeyId, status: 'MATERIALIZED' },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                select: {
                  testCaseId: true,
                  scenarioContentHash: true,
                  portfolioRecordId: true,
                  targetBindingAssociations: {
                    where: { targetBinding: { targetProjectId } },
                    select: { targetBinding: { select: { testCaseId: true } } },
                  },
                },
              },
            },
          },
        },
      },
      preparedRuntimeCapsules: {
        where: { targetProjectId, materialization: { targetProjectId, journeyId } },
        select: { id: true, materialization: { select: { scenarioRevisionId: true } } },
      },
      executionCycles: {
        where: { targetProjectId },
        orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        select: {
          testRuns: {
            where: { testRun: { targetProjectId } },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            select: {
              createdAt: true,
              preparedCapsuleId: true,
              testRun: {
                select: {
                  id: true,
                  name: true,
                  status: true,
                  result: true,
                  reports: {
                    where: { targetProjectId },
                    select: { id: true, createdAt: true },
                  },
                },
              },
            },
          },
        },
      },
      triageReports: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          createdAt: true,
          review: { select: { kind: true } },
          closure: { select: { id: true } },
        },
      },
    },
  })
  if (!journey) throw new ServiceError('Quality Journey target scope was not found.', 'NOT_FOUND', 404)

  const scoped = (href: string) => withProjectScope(href, targetProjectId)
  const artifactHref = (kind: string, id: string) =>
    scoped(`/quality-journeys/${encodeURIComponent(journeyId)}/artifacts/${encodeURIComponent(`${kind}:${id}`)}`)
  const brief = journey.revisions[0]
  const requirements = journey.analysisRevisions.map(revision => ({
    id: revision.id,
    title: `Requirements · Revision ${revision.revision}`,
    status: revision.decision?.decision ?? (revision.publication ? 'In review' : 'Draft'),
    href: scoped(`/knowledge/requirements/${encodeURIComponent(revision.id)}`),
  }))

  const scenarioCases = new Map(
    journey.scenarioPortfolioRevisions.flatMap(portfolio =>
      portfolio.scenarios.map(scenario => {
        const candidates = scenario.automationMaterializations.flatMap(materialization => {
          if (
            materialization.portfolioRecordId !== portfolio.id ||
            materialization.scenarioContentHash !== scenario.contentHash
          )
            return []
          const bindingId = materialization.targetBindingAssociations[0]?.targetBinding.testCaseId
          if (bindingId && materialization.testCaseId && bindingId !== materialization.testCaseId) return []
          return materialization.testCaseId ?? bindingId ?? []
        })
        return [scenario.id, candidates] as const
      }),
    ),
  )
  const caseIds = [...new Set([...scenarioCases.values()].flat())]
  const savedCases = new Set(
    caseIds.length
      ? (
          await client.testCase.findMany({
            where: { id: { in: caseIds }, targetProjectId, archivedAt: null },
            select: { id: true },
          })
        ).map(testCase => testCase.id)
      : [],
  )
  const scenarioTitles = new Map<string, string>()
  const scenarios = journey.scenarioPortfolioRevisions.flatMap(portfolio =>
    portfolio.scenarios.map(scenario => {
      const title = readPreview(scenarioTitle, scenario.behavioralIntentJson)?.title ?? scenario.stableScenarioId
      const testCaseId = scenarioCases.get(scenario.id)?.find(id => savedCases.has(id))
      scenarioTitles.set(scenario.scenarioRevisionId, title)
      return {
        id: scenario.id,
        title,
        label: `Portfolio ${portfolio.revision}`,
        status: scenario.decisions[0]?.decision ?? (portfolio.status === 'IN_REVIEW' ? 'In review' : 'Undecided'),
        href: testCaseId
          ? scoped(`/test-cases/${encodeURIComponent(testCaseId)}`)
          : artifactHref('SCENARIO_REVISION', scenario.id),
      }
    }),
  )
  const capsuleScenarios = new Map(
    journey.preparedRuntimeCapsules.map(capsule => [capsule.id, capsule.materialization.scenarioRevisionId]),
  )
  const reports: JourneyComposerArtifact[] = journey.triageReports.map((report, index) => ({
    id: `triage:${report.id}`,
    title: `Triage report ${index + 1}`,
    status: report.closure ? 'Approved' : report.review ? 'Reviewed' : 'In review',
    createdAt: report.createdAt.toISOString(),
    href: artifactHref('TRIAGE_REPORT', report.id),
  }))
  const runs = journey.executionCycles
    .flatMap((cycle, index) =>
      cycle.testRuns.map(binding => {
        const { testRun } = binding
        const scenarioId = testRun.id.startsWith('qjgtr_') ? undefined : capsuleScenarios.get(binding.preparedCapsuleId)
        const title = (scenarioId && scenarioTitles.get(scenarioId)) || testRun.name
        const label = `Execution ${index + 1}`
        for (const report of testRun.reports) {
          reports.push({
            id: `run-report:${report.id}`,
            title,
            label: `${label} · Run report`,
            createdAt: report.createdAt.toISOString(),
            href: scoped(`/reports/${encodeURIComponent(report.id)}`),
          })
        }
        return {
          id: testRun.id,
          title,
          label,
          status: testRun.status === 'COMPLETED' && testRun.result !== 'PENDING' ? testRun.result : testRun.status,
          createdAt: binding.createdAt.toISOString(),
          href: scoped(`/test-runs/${encodeURIComponent(testRun.id)}`),
        }
      }),
    )
    .sort(newestFirst)

  return {
    brief: brief
      ? [{ id: brief.id, title: 'Original brief', href: artifactHref('REQUIREMENT_REVISION', brief.id) }]
      : [],
    requirements,
    scenarios,
    runs,
    reports: reports.sort(newestFirst),
  }
}

function newestFirst(a: { id: string; createdAt?: string }, b: { id: string; createdAt?: string }) {
  return (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.id.localeCompare(b.id)
}
