import { hasNativeScenarioBindings, nativeScenarioBindingSelect } from '@/lib/engine-native/native-scenario-bindings'
import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { locatorStepNames, nameLocatorsInText } from '@/lib/locator-step-text'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { compileReviewedPortablePlaywright } from '@/lib/runtime-capsule/journey-export-plan'
import { AuthoredExportError, compileAuthoredPortablePlaywright } from '@/lib/runtime-capsule/authored-export-plan'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { playwrightProjectFiles } from '@/lib/project-export/playwright-project'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { ServiceError } from '@/services/shared/errors'
import {
  preparedExportJourneyStates,
  preparationCycleId,
  readApprovedPreparedNativeSource,
} from './prepared-native-export'

const maxScenarios = 50

export type PlaywrightExportIssue = {
  scenarioId: string
  reason: string
  title?: string
  journeyId?: string
  testCaseId?: string
}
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
  live: LiveCase | undefined,
  reviewed: Awaited<ReturnType<typeof readApprovedPreparedNativeSource>>['selection'][number],
) {
  const { testCase, suite } = reviewed
  return Boolean(
    live &&
    !hasNativeScenarioBindings(live) &&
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

const liveCaseSelect = (projectId: string) =>
  ({
    ...nativeScenarioBindingSelect,
    id: true,
    title: true,
    steps: {
      select: { order: true, gherkinStep: true, label: true, invocationJson: true },
      orderBy: { order: 'asc' },
      take: 129,
    },
    flowBlocks: { select: { id: true }, take: 1 },
    TestSuite: {
      where: {
        targetProjectId: projectId,
        archivedAt: null,
        module: { archivedAt: null, targetProjectId: projectId },
      },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    },
  }) satisfies Prisma.TestCaseSelect
type LiveCase = Prisma.TestCaseGetPayload<{ select: ReturnType<typeof liveCaseSelect> }>

/** Compile a saved test that no Journey made. The person who saved it is its author, so it needs no approval. */
async function readAuthoredCase(
  tx: Prisma.TransactionClient,
  projectId: string,
  baseUrls: string[],
  live: LiveCase,
) {
  if (hasNativeScenarioBindings(live))
    throw new AuthoredExportError('Export the reviewed native source to preserve flow and resource bindings.')
  const { id, title, steps, flowBlocks, TestSuite: [suite] } = live
  if (!suite) throw new AuthoredExportError('It isn’t in a suite. Add it to one first.')
  if (flowBlocks.length) throw new AuthoredExportError('It groups steps into blocks, which can’t be exported yet.')
  const invocations = steps.map(step => stepInvocationSchema.parse(JSON.parse(step.invocationJson)))
  const { sealedDefinitions, locatorIds } = await resolveAuthoredDefinitions({ invocations, prisma: tx })
  if (sealedDefinitions.some(row => row.definition.execution.kind === 'native-operation'))
    throw new AuthoredExportError('Export the reviewed native source to preserve native Actions.')
  const locators = await tx.locator.findMany({
    where: { id: { in: [...locatorIds] }, targetProjectId: projectId, archivedAt: null },
    select: { id: true, name: true, value: true, locatorGroup: { select: { name: true } } },
  })
  const compiled = compileAuthoredPortablePlaywright({
    invocations,
    definitions: sealedDefinitions,
    locators: locators.map(({ id, name, value }) => ({ id, name, value })),
    baseUrls,
  })
  const savedSteps = steps.map(step => step.gherkinStep.trim() || step.label)
  const contentHash = hashCanonical({ title, gherkinSteps: savedSteps, planHash: compiled.planHash })
  const names = locatorStepNames(locators.map(row => ({ ...row, groupName: row.locatorGroup?.name })))
  const gherkinSteps = savedSteps.map(step => nameLocatorsInText(step, names))
  return { ...compiled, id, title, suite, gherkinSteps, contentHash, revisionId: id + ':' + contentHash.slice(7, 23) }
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
            targetProjectId: true,
            journeyId: true,
            scenarios: {
              select: { stableScenarioId: true, scenarioRevisionId: true, behavioralIntentJson: true },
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
      select: liveCaseSelect(projectId),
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
    journeyId?: string
    testCaseId: string
    changesData: boolean
    scenarioRevisionId: string
    title: string
    intent: string[]
  }[] = []
  const review = new Map<string, ReturnType<typeof compileReviewedPortablePlaywright>['reviewSteps']>()
  const plans = new Map<string, ReturnType<typeof compileReviewedPortablePlaywright>['steps']>()
  const approvedContentHashes = new Map<string, string>()
  const liveById = new Map(liveCases.map(row => [row.id, row]))
  const preparedCaseIds = new Set<string>()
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
    const cycleId = await preparationCycleId(tx, journey.id, journey.activeCycleId)
    for (const { stableScenarioId, scenarioRevisionId, behavioralIntentJson } of portfolio.scenarios) {
      const issue = {
        scenarioId: scenarioRevisionId,
        journeyId: journey.id,
        title: scenarioTitle(behavioralIntentJson, `Test scenario · ${journeyTitle}`),
      }
      const capsules = await tx.qualityJourneyPreparedRuntimeCapsule.findMany({
        where: {
          targetProjectId: projectId,
          journeyId: journey.id,
          cycleId,
          status: 'PREPARED',
          materialization: { scenarioRevisionId },
        },
        select: { id: true, capsuleHash: true },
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
        if (preparedCaseIds.has(testCaseId))
          throw new Error('Multiple active scenarios reference the same saved test scenario.')
        preparedCaseIds.add(testCaseId)
        if (!exactLiveCase(liveById.get(testCaseId), source.selection[0]))
          throw new ServiceError(
            'The published test scenario or suite differs from Preparation. Review and prepare the current test scenario.',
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
          const { testCase } = source.selection[0]
          compiled.push({
            journeyId: journey.id,
            stableScenarioId,
            scenarioRevisionId,
            brief: journeyTitle,
            title: testCase.title,
            gherkinSteps: testCase.steps.map(step => step.gherkinStep),
            reviewSteps,
            testCaseId,
            approvedStepIds,
            planHash,
            sourceHash,
            source: bytes,
            changesData: source.changesData,
          })
          scenarios.push({
            journeyId: journey.id,
            testCaseId,
            changesData: source.changesData,
            scenarioRevisionId,
            title: testCase.title,
            intent: testCase.steps.map(({ gherkinStep, invocation }) => {
              const expected = invocation.inputs.expected
              return typeof expected === 'string' ? `${gherkinStep} — ${expected}` : gherkinStep
            }),
          })
        } catch {
          throw new ServiceError(
            'This test depends on one exact site address, so it cannot run elsewhere. Check the page path instead of the full address, then prepare it again.',
            'CONFLICT',
            409,
          )
        }
      } catch (error) {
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

  const uncovered = liveCases.filter(testCase => !preparedCaseIds.has(testCase.id))
  const [journeyCases, environments] = await Promise.all([
    tx.qualityJourneyAutomationTargetBinding.findMany({
      where: { targetProjectId: projectId, testCaseId: { in: uncovered.map(testCase => testCase.id) } },
      select: { testCaseId: true },
    }),
    tx.environment.findMany({ where: { targetProjectId: projectId, archivedAt: null }, select: { baseUrl: true } }),
  ])
  const journeyCaseIds = new Set(journeyCases.map(row => row.testCaseId))
  /** Saved tests that can't run outside AppraiseJS. They never stop the tests that can. */
  const leftOut: Issue[] = []
  for (const testCase of uncovered) {
    if (journeyCaseIds.has(testCase.id)) {
      issues.push({
        scenarioId: testCase.id,
        title: testCase.title,
        reason:
          'Export requires an approved Journey revision with verified Test preparation for this published scenario. Review it in Authoring, then complete the Journey review and preparation.',
      })
      continue
    }
    try {
      const authored = await readAuthoredCase(
        tx,
        projectId,
        environments.map(row => row.baseUrl),
        testCase,
      )
      const { revisionId, gherkinSteps, changesData } = authored
      review.set(revisionId, authored.reviewSteps)
      plans.set(revisionId, authored.steps)
      approvedContentHashes.set(revisionId, authored.contentHash)
      compiled.push({
        suiteId: authored.suite.id,
        stableScenarioId: testCase.id,
        scenarioRevisionId: revisionId,
        brief: authored.suite.name,
        title: testCase.title,
        gherkinSteps,
        reviewSteps: authored.reviewSteps,
        testCaseId: testCase.id,
        approvedStepIds: authored.approvedStepIds,
        planHash: authored.planHash,
        sourceHash: authored.sourceHash,
        source: authored.source,
        changesData,
      })
      scenarios.push({
        testCaseId: testCase.id,
        changesData,
        scenarioRevisionId: revisionId,
        title: testCase.title,
        intent: gherkinSteps,
      })
    } catch (error) {
      leftOut.push({
        scenarioId: testCase.id,
        testCaseId: testCase.id,
        title: testCase.title,
        reason:
          error instanceof AuthoredExportError
            ? error.message
            : 'One of its steps is missing or has changed. Open the test, check its steps and save it again.',
      })
    }
  }
  if (issues.length) throw blocked(issues)
  if (!compiled.length) {
    if (leftOut.length) throw blocked(leftOut)
    throw blocked([{ scenarioId: projectId, reason: 'Save a test, or approve and prepare a scenario.' }], true)
  }
  return { compiled, scenarios, leftOut, review, plans, approvedContentHashes }
}

/** Use an existing transaction when the approved read must agree with a later local operation. */
export async function previewPlaywrightProjectInTransaction(projectId: string, tx: Prisma.TransactionClient) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
    throw new ServiceError(
      'Prepare native source and export the retained selected-engine package. Legacy export-time compilation is disabled.',
      'CONFLICT',
      409,
    )
  const { compiled, ...reviewed } = await reviewProject(tx, projectId)
  return { files: playwrightProjectFiles(projectId, compiled), ...reviewed }
}

/** The displayed intent and downloadable files come from the same reviewed project snapshot. */
export async function previewPlaywrightProject(projectId: string, client: PrismaClient = prisma) {
  return client.$transaction(tx => previewPlaywrightProjectInTransaction(projectId, tx), { timeout: 20_000 })
}

/** Exports the exact prepared files. No test execution or project/CI records are written. */
export async function exportPlaywrightProject(projectId: string, client: PrismaClient = prisma) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
    throw new ServiceError(
      'Prepare native source and export the retained selected-engine package. Legacy export-time compilation is disabled.',
      'CONFLICT',
      409,
    )
  return (await previewPlaywrightProject(projectId, client)).files
}
