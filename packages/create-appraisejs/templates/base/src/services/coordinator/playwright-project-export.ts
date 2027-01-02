import { checkKey, repositoryTestDataSchema } from '@/lib/quality-journey/repository-test-data'
import { hasNativeScenarioBindings, nativeScenarioBindingSelect } from '@/lib/engine-native/native-scenario-bindings'
import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { locatorStepNames, nameLocatorsInText } from '@/lib/locator-step-text'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { executableJourneyStep } from '@/lib/runtime-capsule/journey-source'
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
    live.description === testCase.description &&
    live.TestSuite.some(row => row.id === suite.id) &&
    live.steps.length === testCase.steps.length &&
    live.steps.every(
      (step, index) =>
        step.order === testCase.steps[index].order &&
        step.label === testCase.steps[index].label &&
        executableJourneyStep(step.gherkinStep, testCase.steps[index].invocation.presentation?.keyword) ===
          testCase.steps[index].gherkinStep &&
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
    description: true,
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
async function readAuthoredCase(tx: Prisma.TransactionClient, projectId: string, baseUrls: string[], live: LiveCase) {
  if (hasNativeScenarioBindings(live))
    throw new AuthoredExportError('Export the reviewed native source to preserve flow and resource bindings.')
  const {
    id,
    title,
    steps,
    flowBlocks,
    TestSuite: [suite],
  } = live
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

async function reviewProject(
  tx: Prisma.TransactionClient,
  projectId: string,
  repository: boolean,
  liveChecks?: Readonly<Record<string, string>>,
) {
  const [project, journeys, liveCases] = await Promise.all([
    tx.targetProject.findUnique({ where: { id: projectId }, select: { id: true, automationFramework: true } }),
    tx.qualityJourney.findMany({
      where: { targetProjectId: projectId, OR: [{ status: 'ACTIVE' }, ...preparedExportJourneyStates] },
      take: maxScenarios + 1,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        activeCycleId: true,
        stage: true,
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
  const leftOut: Issue[] = []
  const compiled: Parameters<typeof playwrightProjectFiles>[1] = []
  const scenarios: {
    journeyId?: string
    testCaseId: string
    changesData: boolean
    runtimeCollection?: string
    scenarioRevisionId: string
    title: string
    intent: string[]
  }[] = []
  const review = new Map<string, ReturnType<typeof compileReviewedPortablePlaywright>['reviewSteps']>()
  const plans = new Map<string, ReturnType<typeof compileReviewedPortablePlaywright>['steps']>()
  const approvedContentHashes = new Map<string, string>()
  const liveById = new Map(liveCases.map(row => [row.id, row]))
  const preparedCaseIds = new Set<string>()
  const preparedCycles = new Map<string, string>()
  for (const journey of journeys) {
    const brief = journey.revisions[0]?.contentJson
    const journeyTitle = brief ? qualityJourneyRequirementSummary(brief) : 'Quality Journey'
    const portfolio = journey.activeScenarioPortfolioRevision
    if (repository && journey.stage === 'ANALYSIS' && !portfolio) {
      leftOut.push({
        journeyId: journey.id,
        scenarioId: journey.id,
        title: journeyTitle,
        reason: 'This Journey has no approved scenario portfolio yet.',
      })
      continue
    }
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
    preparedCycles.set(journey.id, cycleId)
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
        const source = await readApprovedPreparedNativeSource(
          tx,
          {
            targetProjectId: projectId,
            journeyId: journey.id,
            capsuleId: capsules[0].id,
            capsuleHash: capsules[0].capsuleHash,
          },
          { portable: true },
        )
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
        const policy = repository
          ? repositoryTestDataSchema.optional().parse(JSON.parse(behavioralIntentJson).repositoryTestData)
          : undefined
        const reference =
          policy?.mode === 'live'
            ? policy.referencePath
            : policy
              ? undefined
              : liveChecks?.[checkKey(scenarioRevisionId, testCaseId)]
        try {
          const {
            approvedStepIds,
            planHash,
            sourceHash,
            source: bytes,
            reviewSteps,
            steps,
            runtimeCollection,
            runtimeDescriptions,
          } = compileReviewedPortablePlaywright(source, reference)
          if (reference && !runtimeCollection)
            throw new ServiceError(
              'This live check cannot use the approved reference page. Revise the scenario and approve it again.',
              'CONFLICT',
              409,
            )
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
            runtimeCollection,
            runtimeStepIds: runtimeCollection ? reviewSteps.map(step => step.stepId) : undefined,
            gherkinSteps: runtimeDescriptions ?? testCase.steps.map(step => step.gherkinStep),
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
            runtimeCollection: runtimeCollection?.kind,
            scenarioRevisionId,
            title: testCase.title,
            intent: testCase.steps.map(({ gherkinStep, invocation }) => {
              const expected = invocation.inputs.expected
              return typeof expected === 'string' ? `${gherkinStep} — ${expected}` : gherkinStep
            }),
          })
        } catch (error) {
          if (error instanceof ServiceError) throw error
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
      select: {
        testCaseId: true,
        journeyId: true,
        materializationAssociations: {
          select: { materialization: { select: { scenarioRevisionId: true, cycleId: true } } },
        },
      },
    }),
    tx.environment.findMany({ where: { targetProjectId: projectId, archivedAt: null }, select: { baseUrl: true } }),
  ])

  for (const testCase of uncovered) {
    const bindings = journeyCases.filter(row => row.testCaseId === testCase.id)
    if (bindings.length) {
      if (
        repository &&
        bindings.every(
          binding =>
            binding.materializationAssociations.length > 0 &&
            binding.materializationAssociations.every(({ materialization }) =>
              scenarios.some(
                s =>
                  s.journeyId === binding.journeyId &&
                  s.scenarioRevisionId === materialization.scenarioRevisionId &&
                  preparedCycles.get(binding.journeyId) !== materialization.cycleId,
              ),
            ),
        )
      ) {
        leftOut.push({
          testCaseId: testCase.id,
          scenarioId: testCase.id,
          title: testCase.title,
          reason: 'The same scenario revision is included from a newer preparation.',
        })
        continue
      }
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
export async function previewPlaywrightProjectInTransaction(
  projectId: string,
  tx: Prisma.TransactionClient,
  scope: 'project' | 'repository' = 'project',
  liveChecks?: Readonly<Record<string, string>>,
) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
    throw new ServiceError(
      'Prepare native source and export the retained selected-engine package. Legacy export-time compilation is disabled.',
      'CONFLICT',
      409,
    )
  const { compiled, ...reviewed } = await reviewProject(
    tx,
    projectId,
    scope === 'repository',
    scope === 'repository' ? liveChecks : undefined,
  )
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
