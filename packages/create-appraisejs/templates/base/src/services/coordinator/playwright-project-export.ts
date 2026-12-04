import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { compileReviewedPortablePlaywright } from '@/lib/runtime-capsule/journey-native-plan'
import { playwrightProjectFiles } from '@/lib/project-export/playwright-project'
import { ServiceError } from '@/services/shared/errors'
import { readApprovedPreparedNativeSource } from './prepared-native-export'

const maxScenarios = 50

type Issue = { scenarioId: string; reason: string }
const blocked = (issues: Issue[], empty = false) =>
  new ServiceError('Playwright export blocked. Resolve every listed item and retry.', 'CONFLICT', 409, {
    issues,
    empty,
  })

function exactLiveCase(
  live:
    | {
        title: string
        steps: { order: number; invocationJson: string }[]
        flowBlocks: { id: string }[]
        TestSuite: { id: string }[]
      }
    | undefined,
  reviewed: Awaited<ReturnType<typeof readApprovedPreparedNativeSource>>['selection'][number],
) {
  const { testCase, suite } = reviewed
  return Boolean(
    live &&
    !live.flowBlocks.length &&
    live.title === testCase.title &&
    live.TestSuite.some(row => row.id === suite.id) &&
    live.steps.length === testCase.steps.length &&
    live.steps.every(
      (step, index) =>
        step.order === testCase.steps[index].order &&
        canonicalContractJson(JSON.parse(step.invocationJson)) ===
          canonicalContractJson(testCase.steps[index].invocation),
    ),
  )
}

async function reviewProject(tx: Prisma.TransactionClient, projectId: string) {
  const [project, journeys, liveCases] = await Promise.all([
    tx.targetProject.findUnique({ where: { id: projectId }, select: { id: true } }),
    tx.qualityJourney.findMany({
      where: { targetProjectId: projectId, status: 'ACTIVE' },
      take: maxScenarios + 1,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        stage: true,
        activeCycleId: true,
        activeScenarioPortfolioRevision: {
          select: {
            targetProjectId: true,
            journeyId: true,
            scenarios: {
              select: { scenarioRevisionId: true },
              orderBy: { scenarioRevisionId: 'asc' },
              take: maxScenarios + 1,
            },
          },
        },
      },
    }),
    tx.testCase.findMany({
      where: { targetProjectId: projectId, archivedAt: null },
      take: maxScenarios + 1,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        title: true,
        steps: { select: { order: true, invocationJson: true }, orderBy: { order: 'asc' }, take: 4 },
        flowBlocks: { select: { id: true }, take: 1 },
        TestSuite: {
          where: {
            targetProjectId: projectId,
            archivedAt: null,
            module: { archivedAt: null, targetProjectId: projectId },
          },
          select: { id: true },
        },
      },
    }),
  ])
  if (!project) throw new ServiceError('Project not found.', 'NOT_FOUND', 404)
  if (
    journeys.length > maxScenarios ||
    liveCases.length > maxScenarios ||
    journeys.reduce((total, journey) => total + (journey.activeScenarioPortfolioRevision?.scenarios.length ?? 0), 0) >
      maxScenarios
  )
    throw blocked([{ scenarioId: projectId, reason: 'The standalone pilot supports at most 50 active scenarios.' }])

  const issues: Issue[] = []
  const compiled: Parameters<typeof playwrightProjectFiles>[1] = []
  const scenarios: {
    journeyId: string
    scenarioRevisionId: string
    title: string
    intent: string[]
  }[] = []
  const liveById = new Map(liveCases.map(row => [row.id, row]))
  const preparedCaseIds = new Set<string>()
  for (const journey of journeys) {
    const portfolio = journey.activeScenarioPortfolioRevision
    if (
      !portfolio ||
      portfolio.targetProjectId !== projectId ||
      portfolio.journeyId !== journey.id ||
      !portfolio.scenarios.length
    ) {
      issues.push({ scenarioId: journey.id, reason: 'Review the active Journey and prepare its scenario portfolio.' })
      continue
    }
    for (const { scenarioRevisionId } of portfolio.scenarios) {
      if (journey.stage !== 'AUTOMATION') {
        issues.push({
          scenarioId: scenarioRevisionId,
          reason: 'The active revision must be in Preparation before export.',
        })
        continue
      }
      const capsules = await tx.qualityJourneyPreparedRuntimeCapsule.findMany({
        where: {
          targetProjectId: projectId,
          journeyId: journey.id,
          cycleId: journey.activeCycleId,
          status: 'PREPARED',
          materialization: { scenarioRevisionId },
        },
        select: { id: true, capsuleHash: true },
        take: 2,
      })
      if (capsules.length !== 1) {
        issues.push({
          scenarioId: scenarioRevisionId,
          reason: 'Approve the exact revision and prepare one current capsule.',
        })
        continue
      }
      try {
        const source = await readApprovedPreparedNativeSource(tx, {
          targetProjectId: projectId,
          journeyId: journey.id,
          capsuleId: capsules[0].id,
          capsuleHash: capsules[0].capsuleHash,
        })
        const testCaseId = source.identity.testCaseId
        if (preparedCaseIds.has(testCaseId)) throw new Error('Multiple active scenarios reference the same test case.')
        preparedCaseIds.add(testCaseId)
        if (!exactLiveCase(liveById.get(testCaseId), source.selection[0]))
          throw new ServiceError(
            'The published case or suite differs from Preparation. Review and prepare the current case.',
            'CONFLICT',
            409,
          )
        try {
          const { approvedStepIds, planHash, sourceHash, source: bytes } = compileReviewedPortablePlaywright(source)
          compiled.push({
            journeyId: journey.id,
            scenarioRevisionId,
            testCaseId,
            approvedStepIds,
            planHash,
            sourceHash,
            source: bytes,
          })
          const { testCase } = source.selection[0]
          scenarios.push({
            journeyId: journey.id,
            scenarioRevisionId,
            title: testCase.title,
            intent: testCase.steps.map(({ gherkinStep, invocation }) => {
              const expected = invocation.inputs.expected
              return typeof expected === 'string' ? `${gherkinStep} — ${expected}` : gherkinStep
            }),
          })
        } catch {
          throw new ServiceError(
            'Use environment-base navigation followed by an exact title assertion. An optional URL assertion must use a path literal.',
            'CONFLICT',
            409,
          )
        }
      } catch (error) {
        issues.push({
          scenarioId: scenarioRevisionId,
          reason:
            error instanceof ServiceError
              ? error.message
              : 'The active approval or prepared data could not be verified. Review and prepare it again.',
        })
      }
    }
  }

  for (const testCase of liveCases) {
    if (!preparedCaseIds.has(testCase.id))
      issues.push({
        scenarioId: testCase.id,
        reason: 'This published case has no verified active Journey approval and preparation.',
      })
  }
  if (issues.length) throw blocked(issues)
  if (!compiled.length)
    throw blocked([{ scenarioId: projectId, reason: 'Approve and prepare at least one scenario.' }], true)
  return { compiled, scenarios }
}

/** The displayed intent and downloadable files come from the same reviewed project snapshot. */
export async function previewPlaywrightProject(projectId: string, client: PrismaClient = prisma) {
  const { compiled, scenarios } = await client.$transaction(tx => reviewProject(tx, projectId), { timeout: 20_000 })
  return { files: playwrightProjectFiles(projectId, compiled), scenarios }
}

/** Exports the exact prepared files. No test execution or project/CI records are written. */
export async function exportPlaywrightProject(projectId: string, client: PrismaClient = prisma) {
  return (await previewPlaywrightProject(projectId, client)).files
}
