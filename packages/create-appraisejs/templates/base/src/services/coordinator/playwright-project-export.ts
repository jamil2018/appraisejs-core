import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { compileReviewedPortablePlaywright } from '@/lib/runtime-capsule/journey-native-plan'
import { playwrightProjectFiles } from '@/lib/project-export/playwright-project'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { ServiceError } from '@/services/shared/errors'
import { preparedExportJourneyStates, readApprovedPreparedNativeSource } from './prepared-native-export'

const maxScenarios = 50

export type PlaywrightExportIssue = { scenarioId: string; reason: string; title?: string; journeyId?: string }
type Issue = PlaywrightExportIssue

function scenarioTitle(intent: string, fallback: string): string {
  try {
    const parsed: { title?: unknown } | null = JSON.parse(intent)
    return typeof parsed?.title === 'string' && parsed.title.trim() ? parsed.title : fallback
  } catch {
    return fallback
  }
}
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
    tx.targetProject.findUnique({ where: { id: projectId }, select: { id: true, automationFramework: true } }),
    tx.qualityJourney.findMany({
      where: { targetProjectId: projectId, OR: [{ status: 'ACTIVE' }, ...preparedExportJourneyStates] },
      take: maxScenarios + 1,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        activeCycleId: true,
        revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true } },
        activeScenarioPortfolioRevision: {
          select: {
            id: true,
            targetProjectId: true,
            journeyId: true,
            scenarios: {
              select: { scenarioRevisionId: true, behavioralIntentJson: true },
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
  requireCompatibleProjectAutomation(projectId, project.automationFramework, 'playwright')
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
  const review = new Map<string, ReturnType<typeof compileReviewedPortablePlaywright>['reviewSteps']>()
  const plans = new Map<string, ReturnType<typeof compileReviewedPortablePlaywright>['steps']>()
  const approvedContentHashes = new Map<string, string>()
  const liveById = new Map(liveCases.map(row => [row.id, row]))
  const preparedCaseIds = new Set<string>()
  const diagnosedCaseIds = new Set<string>()
  for (const journey of journeys) {
    const brief = journey.revisions[0]?.contentJson
    const journeyTitle = brief ? qualityJourneyRequirementSummary(brief) : 'Quality Journey'
    const portfolio = journey.activeScenarioPortfolioRevision
    if (
      !portfolio ||
      portfolio.targetProjectId !== projectId ||
      portfolio.journeyId !== journey.id ||
      !portfolio.scenarios.length
    ) {
      issues.push({
        scenarioId: journey.id,
        title: journeyTitle,
        journeyId: journey.id,
        reason: 'Open the Journey, review its test scenarios, and approve the scenarios you want to prepare.',
      })
      continue
    }
    for (const { scenarioRevisionId, behavioralIntentJson } of portfolio.scenarios) {
      const issue = {
        scenarioId: scenarioRevisionId,
        journeyId: journey.id,
        title: scenarioTitle(behavioralIntentJson, `Test scenario · ${journeyTitle}`),
      }
      const capsules = await tx.qualityJourneyPreparedRuntimeCapsule.findMany({
        where: {
          targetProjectId: projectId,
          journeyId: journey.id,
          cycleId: journey.activeCycleId,
          status: 'PREPARED',
          materialization: { scenarioRevisionId },
        },
        select: {
          id: true,
          capsuleHash: true,
          materialization: {
            select: {
              status: true,
              targetProjectId: true,
              journeyId: true,
              cycleId: true,
              scenarioRevisionId: true,
              portfolioRecordId: true,
              testCaseId: true,
            },
          },
        },
        take: 2,
      })
      if (capsules.length !== 1) {
        issues.push({
          ...issue,
          reason:
            'Approve this exact scenario revision, then finish Test preparation. Reopen this export when the prepared test is ready.',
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
          const {
            approvedStepIds,
            planHash,
            sourceHash,
            source: bytes,
            reviewSteps,
            steps,
          } = compileReviewedPortablePlaywright(source)
          review.set(scenarioRevisionId, reviewSteps)
          plans.set(scenarioRevisionId, steps)
          approvedContentHashes.set(scenarioRevisionId, source.identity.scenarioContentHash)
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
        const materialization = capsules[0].materialization
        if (
          error instanceof ServiceError &&
          error.details?.protocol === 'PREPARED_NATIVE_COMPATIBILITY_V1' &&
          error.details?.reason === 'UNQUALIFIED_OPERATION' &&
          materialization.status === 'MATERIALIZED' &&
          materialization.targetProjectId === projectId &&
          materialization.journeyId === journey.id &&
          materialization.cycleId === journey.activeCycleId &&
          materialization.scenarioRevisionId === scenarioRevisionId &&
          materialization.portfolioRecordId === portfolio.id &&
          materialization.testCaseId &&
          liveById.has(materialization.testCaseId)
        )
          diagnosedCaseIds.add(materialization.testCaseId)
        issues.push({
          ...issue,
          reason:
            error instanceof ServiceError
              ? error.message
              : 'The active approval or prepared data could not be verified. Review and prepare it again.',
        })
      }
    }
  }

  for (const testCase of liveCases) {
    if (!preparedCaseIds.has(testCase.id) && !diagnosedCaseIds.has(testCase.id))
      issues.push({
        scenarioId: testCase.id,
        title: testCase.title,
        reason:
          'Export requires an approved Journey revision with verified Test preparation for this published scenario. Review it in Authoring, then complete the Journey review and preparation.',
      })
  }
  if (issues.length) throw blocked(issues)
  if (!compiled.length)
    throw blocked([{ scenarioId: projectId, reason: 'Approve and prepare at least one scenario.' }], true)
  return { compiled, scenarios, review, plans, approvedContentHashes }
}

/** Use an existing transaction when the approved read must agree with a later local operation. */
export async function previewPlaywrightProjectInTransaction(projectId: string, tx: Prisma.TransactionClient) {
  const { compiled, scenarios, review, plans, approvedContentHashes } = await reviewProject(tx, projectId)
  return { files: playwrightProjectFiles(projectId, compiled), scenarios, review, plans, approvedContentHashes }
}

/** The displayed intent and downloadable files come from the same reviewed project snapshot. */
export async function previewPlaywrightProject(projectId: string, client: PrismaClient = prisma) {
  return client.$transaction(tx => previewPlaywrightProjectInTransaction(projectId, tx), { timeout: 20_000 })
}

/** Exports the exact prepared files. No test execution or project/CI records are written. */
export async function exportPlaywrightProject(projectId: string, client: PrismaClient = prisma) {
  return (await previewPlaywrightProject(projectId, client)).files
}
