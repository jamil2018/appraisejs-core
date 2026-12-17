import { createHash, randomUUID } from 'node:crypto'
import {
  BrowserEngine,
  StepKeyword,
  StepParameterType,
  StepStatus,
  TagType,
  StepIcon,
  TestRunResult,
  TestRunStatus,
  TestRunTestCaseResult,
  TestRunTestCaseStatus,
  type Prisma,
} from '@prisma/client'
import type { Page } from '@playwright/test'

import prisma from '../../src/config/db-config'
import { StepDefinitionRegistryService } from '../../src/services/step-definition/step-definition-registry-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../../packages/cucumber-runtime/src/step-definitions'
import { sharedResourceKinds, type SharedResourceKind } from '../../src/lib/quality-journey/shared-resource-contract'
import {
  initializeNewTargetSharedResourceCoverage,
  reserveSharedResourceInsert,
} from '../../src/services/coordinator/quality-journey-shared-resource-guard-service'

export const seededIds = {
  targetProject: '00000000-0000-4000-8000-000000000001',
  module: 'e2e-module',
  environment: 'e2e-environment',
  tag: 'e2e-tag',
  locatorGroup: 'e2e-locator-group',
  locator: 'e2e-locator',
  stepDefinition: 'browser.navigation.goto',
  testCase: 'e2e-test-case',
  testCaseStep: 'e2e-test-case-step',
  testSuite: 'e2e-test-suite',
  testRun: 'e2e-test-run',
  testRunRunId: 'e2e-run-id',
  testRunTestCase: 'e2e-test-run-test-case',
  testRunLog: 'e2e-test-run-log',
  report: 'e2e-report',
  reportFeature: 'e2e-report-feature',
  reportScenario: 'e2e-report-scenario',
  reportStep: 'e2e-report-step',
  reportTestCase: 'e2e-report-test-case',
  templateTestCase: 'e2e-template-test-case',
  templateTestCaseStep: 'e2e-template-test-case-step',
  invalidTopologyTestCase: 'e2e-invalid-topology-case',
  secondModule: 'e2e-second-module',
  secondTestSuite: 'e2e-second-suite',
  secondTestCase: 'e2e-second-case',
  failedTestRun: 'e2e-failed-run',
  failedTestRunRunId: 'e2e-failed-run-id',
  pendingTestRun: 'e2e-pending-run',
  pendingTestRunRunId: 'e2e-pending-run-id',
  runningTestRun: 'e2e-running-run',
  runningTestRunRunId: 'e2e-running-run-id',
}
const defaultSeededIds = { ...seededIds }

function seededNavigationInvocation() {
  const definition = builtInStepDefinitions.find(item => item.identity.id === seededIds.stepDefinition)
  if (!definition) throw new Error(`Missing built-in Step Definition ${seededIds.stepDefinition}.`)
  return {
    step: {
      id: definition.identity.id,
      version: definition.identity.version,
      definitionHash: computeStepReferenceHash(definition),
    },
    inputs: { url: '/' },
    presentation: { keyword: 'When' as const, description: 'the user navigates to the / url' },
  }
}

export async function resetE2eData(): Promise<void> {
  Object.assign(seededIds, defaultSeededIds)
  await prisma.$transaction([
    prisma.reportStep.deleteMany(),
    prisma.reportHook.deleteMany(),
    prisma.reportScenarioTag.deleteMany(),
    prisma.reportTestCase.deleteMany(),
    prisma.reportScenario.deleteMany(),
    prisma.reportFeatureTag.deleteMany(),
    prisma.reportFeature.deleteMany(),
    prisma.report.deleteMany(),
    prisma.testRunLog.deleteMany(),
    prisma.testRunTestCase.deleteMany(),
    prisma.testRun.deleteMany(),
    prisma.testCaseFlowBlockNode.deleteMany(),
    prisma.testCaseFlowBlock.deleteMany(),
    prisma.testCaseStepParameter.deleteMany(),
    prisma.testCaseStep.deleteMany(),
    prisma.testCase.deleteMany(),
    prisma.templateTestCaseFlowBlockNode.deleteMany(),
    prisma.templateTestCaseFlowBlock.deleteMany(),
    prisma.templateTestCaseStepParameter.deleteMany(),
    prisma.templateTestCaseStep.deleteMany(),
    prisma.templateTestCase.deleteMany(),
    prisma.conflictResolution.deleteMany(),
    prisma.locator.deleteMany(),
    prisma.locatorGroup.deleteMany(),
    prisma.testSuite.deleteMany(),
    prisma.tag.deleteMany(),
    prisma.environment.deleteMany(),
    prisma.module.deleteMany(),
    prisma.testCaseMetrics.deleteMany(),
    prisma.testSuiteMetrics.deleteMany(),
    prisma.dashboardMetrics.deleteMany(),
    prisma.targetProject.deleteMany({ where: { id: seededIds.targetProject } }),
  ])
}

export async function resetGuardedAuthoringE2eData(page: Page): Promise<void> {
  await resetE2eData()
  await selectFreshAuthoringProject(page)
}

export async function selectFreshAuthoringProject(page: Page): Promise<void> {
  // The M06 retained guard/coverage triggers prohibit fixture identity reuse.
  // Each guarded browser test gets a fresh project and finite root set.
  for (const key of Object.keys(seededIds) as (keyof typeof seededIds)[]) {
    if (key !== 'stepDefinition') seededIds[key] = `e2e-${key}-${randomUUID()}`
  }
  seededIds.targetProject = randomUUID()
  await page.context().addCookies([
    {
      name: 'appraise-active-project',
      value: seededIds.targetProject,
      url: process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3200}`,
    },
  ])
}

export async function seedEmptyProject(guarded = false): Promise<void> {
  if (!guarded) {
    await prisma.targetProject.create({
      data: {
        id: seededIds.targetProject,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'workspace:/e2e/appraisejs',
        canonicalPath: '/e2e/appraisejs',
        displayName: 'E2E AppraiseJS',
        fingerprint: 'e2e-appraisejs-fixture',
      },
    })
    return
  }
  await prisma.$transaction(async tx => {
    await initializeNewTargetSharedResourceCoverage(tx, seededIds.targetProject)
    await tx.targetProject.create({
      data: {
        id: seededIds.targetProject,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `workspace:/e2e/appraisejs/${seededIds.targetProject}`,
        canonicalPath: `/e2e/appraisejs/${seededIds.targetProject}`,
        displayName: 'E2E AppraiseJS',
        fingerprint: `e2e-appraisejs-fixture-${seededIds.targetProject}`,
      },
    })
  })
}

async function seedRoot(
  guarded: boolean,
  kind: SharedResourceKind,
  resourceId: string,
  insert: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<void> {
  if (!guarded) {
    await insert(prisma)
    return
  }
  await prisma.$transaction(async tx => {
    await reserveSharedResourceInsert(tx, seededIds.targetProject, { kind, resourceId })
    await insert(tx)
  })
}

async function completeSyntheticSeedCoverage(): Promise<void> {
  // Fixture-only Journey-free proof for the finite authored roots below. This
  // is never called by product code or used as a production coverage issuer.
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const census: Record<SharedResourceKind, string[]> = {
    MODULE: [seededIds.module, seededIds.secondModule],
    LOCATOR_GROUP: [seededIds.locatorGroup],
    LOCATOR: [seededIds.locator],
    TEST_CASE: [seededIds.testCase, seededIds.secondTestCase],
    TEST_SUITE: [seededIds.testSuite, seededIds.secondTestSuite],
  }
  await prisma.$transaction(async tx => {
    const scope = { targetProjectId: seededIds.targetProject }
    const [journey, use, claim, ensureReceipt] = await Promise.all([
      tx.qualityJourney.findFirst({ where: scope, select: { id: true } }),
      tx.qualityJourneySharedResourceUse.findFirst({ where: scope, select: { id: true } }),
      tx.qualityJourneySharedResourceClaim.findFirst({ where: scope, select: { id: true } }),
      tx.qualityJourneyLocatorEnsureReceipt.findFirst({ where: scope, select: { id: true } }),
    ])
    if (journey || use || claim || ensureReceipt)
      throw new Error('Synthetic E2E coverage requires a Journey-free fixture')
    for (const kind of sharedResourceKinds) {
      const resourceIds = census[kind].sort()
      const actualIds = (
        kind === 'MODULE'
          ? await tx.module.findMany({ where: { targetProjectId: seededIds.targetProject }, select: { id: true } })
          : kind === 'LOCATOR_GROUP'
            ? await tx.locatorGroup.findMany({
                where: { targetProjectId: seededIds.targetProject },
                select: { id: true },
              })
            : kind === 'LOCATOR'
              ? await tx.locator.findMany({ where: { targetProjectId: seededIds.targetProject }, select: { id: true } })
              : kind === 'TEST_CASE'
                ? await tx.testCase.findMany({
                    where: { targetProjectId: seededIds.targetProject },
                    select: { id: true },
                  })
                : await tx.testSuite.findMany({
                    where: { targetProjectId: seededIds.targetProject },
                    select: { id: true },
                  })
      )
        .map(row => row.id)
        .sort()
      if (JSON.stringify(actualIds) !== JSON.stringify(resourceIds))
        throw new Error(`Synthetic E2E ${kind} census differs from seeded roots`)
      const guards = await tx.qualityJourneySharedResourceGuard.findMany({
        where: { targetProjectId: seededIds.targetProject, kind },
        select: { resourceId: true, resourceState: true },
      })
      if (
        JSON.stringify(guards.map(row => row.resourceId).sort()) !== JSON.stringify(resourceIds) ||
        guards.some(row => row.resourceState !== 'LIVE')
      )
        throw new Error(`Synthetic E2E ${kind} guards differ from seeded roots`)
      await tx.qualityJourneySharedResourceCoverage.update({
        where: {
          targetProjectId_kind_protocolVersion: { targetProjectId: seededIds.targetProject, kind, protocolVersion: 1 },
        },
        data: {
          state: 'COMPLETE',
          epoch: { increment: 1 },
          proofKind: 'JOURNEY_FREE_V1',
          completedAt: new Date(),
          writerClosureDigest: digest(`SYNTHETIC_E2E_ONLY:writer:${kind}`),
          readerClosureDigest: digest(`SYNTHETIC_E2E_ONLY:reader:${kind}`),
          sourceUniverseDigest: digest(
            JSON.stringify({ syntheticOnly: true, targetProjectId: seededIds.targetProject, kind, resourceIds }),
          ),
          reconciliationDigest: digest(`SYNTHETIC_E2E_ONLY:no-Journey:${seededIds.targetProject}:${kind}`),
        },
      })
    }
  })
}

export async function seedCoreData(guarded = false): Promise<void> {
  const now = new Date('2026-01-01T00:00:00.000Z')
  const completedAt = new Date('2026-01-01T00:00:04.000Z')
  const stepRegistry = new StepDefinitionRegistryService(prisma)
  for (const definition of builtInStepDefinitions)
    await stepRegistry.registerBuiltIn(definition, 'e2e-source-conformance')
  const navigationInvocationJson = JSON.stringify(seededNavigationInvocation())

  await seedEmptyProject(guarded)

  await seedRoot(guarded, 'MODULE', seededIds.module, tx =>
    tx.module.create({
      data: {
        id: seededIds.module,
        name: 'E2E Auth',
        targetProjectId: seededIds.targetProject,
      },
    }),
  )

  await prisma.environment.create({
    data: {
      id: seededIds.environment,
      name: 'E2E Local',
      baseUrl: 'http://127.0.0.1:3200',
      apiBaseUrl: 'http://127.0.0.1:3200/api',
      username: 'tester',
      passwordEnvironmentVariable: 'APPRAISE_E2E_PASSWORD',
      credentialState: 'REFERENCE_CONFIGURED',
      targetProjectId: seededIds.targetProject,
    },
  })

  await prisma.tag.create({
    data: {
      id: seededIds.tag,
      name: 'E2E Smoke',
      tagExpression: '@e2e-smoke',
      type: TagType.FILTER,
      targetProjectId: seededIds.targetProject,
    },
  })

  await seedRoot(guarded, 'LOCATOR_GROUP', seededIds.locatorGroup, tx =>
    tx.locatorGroup.create({
      data: {
        id: seededIds.locatorGroup,
        name: 'E2E Login Page',
        route: '/login',
        moduleId: seededIds.module,
        targetProjectId: seededIds.targetProject,
      },
    }),
  )

  await seedRoot(guarded, 'LOCATOR', seededIds.locator, tx =>
    tx.locator.create({
      data: {
        id: seededIds.locator,
        name: 'E2E Sign In Button',
        value: 'text=Sign in',
        locatorGroupId: seededIds.locatorGroup,
        targetProjectId: seededIds.targetProject,
      },
    }),
  )

  await seedRoot(guarded, 'TEST_CASE', seededIds.testCase, tx =>
    tx.testCase.create({
      data: {
        id: seededIds.testCase,
        title: 'E2E seeded login works',
        description: 'Seeded login smoke case',
        targetProjectId: seededIds.targetProject,
        tags: {
          connect: [{ id: seededIds.tag }],
        },
        steps: {
          create: [
            {
              id: seededIds.testCaseStep,
              order: 0,
              gherkinStep: 'When the user navigates to the / url',
              icon: StepIcon.NAVIGATION,
              label: 'Navigate to URL',
              invocationJson: navigationInvocationJson,
              parameters: {
                create: [
                  {
                    name: 'url',
                    value: '/',
                    order: 0,
                    type: StepParameterType.STRING,
                  },
                ],
              },
            },
          ],
        },
      },
    }),
  )

  await seedRoot(guarded, 'TEST_SUITE', seededIds.testSuite, tx =>
    tx.testSuite.create({
      data: {
        id: seededIds.testSuite,
        name: 'E2E Auth Suite',
        description: 'Seeded suite for E2E feature generation',
        moduleId: seededIds.module,
        targetProjectId: seededIds.targetProject,
        tags: {
          connect: [{ id: seededIds.tag }],
        },
        testCases: {
          connect: [{ id: seededIds.testCase }],
        },
      },
    }),
  )

  await prisma.testRun.create({
    data: {
      id: seededIds.testRun,
      runId: seededIds.testRunRunId,
      name: 'E2E Completed Run',
      status: TestRunStatus.COMPLETED,
      result: TestRunResult.PASSED,
      startedAt: now,
      completedAt,
      environmentId: seededIds.environment,
      browserEngine: BrowserEngine.CHROMIUM,
      testWorkersCount: 1,
      targetProjectId: seededIds.targetProject,
      tags: {
        connect: [{ id: seededIds.tag }],
      },
      testCases: {
        create: [
          {
            id: seededIds.testRunTestCase,
            testCaseId: seededIds.testCase,
            testSuiteId: seededIds.testSuite,
            status: TestRunTestCaseStatus.COMPLETED,
            result: TestRunTestCaseResult.PASSED,
          },
        ],
      },
    },
  })

  await prisma.testRunLog.create({
    data: {
      id: seededIds.testRunLog,
      testRunId: seededIds.testRunRunId,
      logs: JSON.stringify([
        {
          type: 'stdout',
          message: 'E2E seeded run started',
          timestamp: now.toISOString(),
        },
        {
          type: 'status',
          message: 'Process exited with code 0',
          timestamp: completedAt.toISOString(),
        },
      ]),
    },
  })

  await prisma.report.create({
    data: {
      id: seededIds.report,
      name: 'E2E Report',
      description: 'Seeded report for E2E smoke coverage',
      testRunId: seededIds.testRun,
      targetProjectId: seededIds.targetProject,
      features: {
        create: [
          {
            id: seededIds.reportFeature,
            name: 'E2E Auth Suite',
            description: 'Seeded suite for E2E feature generation',
            uri: 'automation/features/e2e-auth/e2e-auth-suite.feature',
            line: 1,
            keyword: 'Feature',
            scenarios: {
              create: [
                {
                  id: seededIds.reportScenario,
                  name: '[E2E seeded login works] Seeded login smoke case',
                  line: 6,
                  keyword: 'Scenario',
                  type: 'scenario',
                  cucumberId: 'e2e-auth-suite;e2e-seeded-login-works',
                  steps: {
                    create: [
                      {
                        id: seededIds.reportStep,
                        keyword: StepKeyword.WHEN,
                        line: 7,
                        name: 'the user navigates to the / url',
                        status: StepStatus.PASSED,
                        duration: '1000000',
                        order: 0,
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    },
  })

  await prisma.reportTestCase.create({
    data: {
      id: seededIds.reportTestCase,
      reportId: seededIds.report,
      testCaseId: seededIds.testCase,
      testRunTestCaseId: seededIds.testRunTestCase,
      reportScenarioId: seededIds.reportScenario,
      duration: '1ms',
    },
  })

  await prisma.dashboardMetrics.create({
    data: {
      failedRecentRunsCount: 0,
      repeatedlyFailingTestsCount: 0,
      flakyTestsCount: 0,
      suitesNotExecutedRecentlyCount: 1,
      targetProjectId: seededIds.targetProject,
    },
  })

  await seedTemplateCatalog(navigationInvocationJson)
  await seedSecondModuleSuite(guarded)
  if (guarded) await completeSyntheticSeedCoverage()
  await seedTestRunVariants()
  await seedDashboardAttentionMetrics()
}

export async function seedTemplateCatalog(
  navigationInvocationJson = JSON.stringify(seededNavigationInvocation()),
): Promise<void> {
  await prisma.templateTestCase.create({
    data: {
      id: seededIds.templateTestCase,
      name: 'E2E Login Template',
      description: 'Reusable login flow for E2E',
      targetProjectId: seededIds.targetProject,
      steps: {
        create: [
          {
            id: seededIds.templateTestCaseStep,
            order: 0,
            gherkinStep: 'When the user navigates to the / url',
            icon: StepIcon.NAVIGATION,
            label: 'Navigate to URL',
            invocationJson: navigationInvocationJson,
            parameters: {
              create: [
                {
                  name: 'url',
                  defaultValue: '/',
                  order: 0,
                  type: StepParameterType.STRING,
                },
              ],
            },
          },
        ],
      },
    },
  })
}

export async function seedInvalidTopologyTestCase(guarded = false): Promise<void> {
  const invocationJson = JSON.stringify(seededNavigationInvocation())
  const nodeIds = ['e2e-invalid-topology-first', 'e2e-invalid-topology-middle', 'e2e-invalid-topology-last']

  await seedRoot(guarded, 'TEST_CASE', seededIds.invalidTopologyTestCase, tx =>
    tx.testCase.create({
      data: {
        id: seededIds.invalidTopologyTestCase,
        title: 'E2E Invalid Topology Case',
        description: 'Persisted malformed flow block used to verify browser-facing rejection.',
        targetProjectId: seededIds.targetProject,
        steps: {
          create: nodeIds.map((flowNodeId, order) => ({
            id: `e2e-invalid-topology-step-${order + 1}`,
            flowNodeId,
            order,
            gherkinStep: 'When the user navigates to the / url',
            icon: StepIcon.NAVIGATION,
            label: 'Navigate to URL',
            invocationJson,
            parameters: {
              create: [{ name: 'url', value: '/', order: 0, type: StepParameterType.STRING }],
            },
          })),
        },
        flowBlocks: {
          create: {
            id: 'e2e-invalid-topology-block',
            name: 'Malformed setup',
            order: 0,
            nodes: {
              create: [{ flowNodeId: nodeIds[0]! }, { flowNodeId: nodeIds[2]! }],
            },
          },
        },
      },
    }),
  )
}

export async function seedSecondModuleSuite(guarded = false): Promise<void> {
  await seedRoot(guarded, 'MODULE', seededIds.secondModule, tx =>
    tx.module.create({
      data: {
        id: seededIds.secondModule,
        name: 'E2E Secondary',
        targetProjectId: seededIds.targetProject,
      },
    }),
  )

  await seedRoot(guarded, 'TEST_CASE', seededIds.secondTestCase, tx =>
    tx.testCase.create({
      data: {
        id: seededIds.secondTestCase,
        title: 'E2E secondary case',
        description: 'Secondary module assignment case',
        targetProjectId: seededIds.targetProject,
      },
    }),
  )

  await seedRoot(guarded, 'TEST_SUITE', seededIds.secondTestSuite, tx =>
    tx.testSuite.create({
      data: {
        id: seededIds.secondTestSuite,
        name: 'E2E Secondary Suite',
        description: 'Suite for assignment coverage',
        moduleId: seededIds.secondModule,
        targetProjectId: seededIds.targetProject,
        testCases: {
          connect: [{ id: seededIds.secondTestCase }],
        },
      },
    }),
  )
}

export async function seedTestRunVariants(): Promise<void> {
  const recentFailedAt = new Date()
  recentFailedAt.setDate(recentFailedAt.getDate() - 1)

  await prisma.testRun.create({
    data: {
      id: seededIds.failedTestRun,
      runId: seededIds.failedTestRunRunId,
      name: 'E2E Failed Run',
      status: TestRunStatus.COMPLETED,
      result: TestRunResult.FAILED,
      startedAt: recentFailedAt,
      completedAt: recentFailedAt,
      environmentId: seededIds.environment,
      browserEngine: BrowserEngine.CHROMIUM,
      testWorkersCount: 1,
      targetProjectId: seededIds.targetProject,
      testCases: {
        create: [
          {
            testCaseId: seededIds.testCase,
            testSuiteId: seededIds.testSuite,
            status: TestRunTestCaseStatus.COMPLETED,
            result: TestRunTestCaseResult.FAILED,
          },
        ],
      },
    },
  })

  await prisma.testRun.create({
    data: {
      id: seededIds.pendingTestRun,
      runId: seededIds.pendingTestRunRunId,
      name: 'E2E Queued Run',
      status: TestRunStatus.QUEUED,
      result: TestRunResult.PENDING,
      environmentId: seededIds.environment,
      browserEngine: BrowserEngine.CHROMIUM,
      testWorkersCount: 1,
      targetProjectId: seededIds.targetProject,
    },
  })

  await prisma.testRun.create({
    data: {
      id: seededIds.runningTestRun,
      runId: seededIds.runningTestRunRunId,
      name: 'E2E Running Run',
      status: TestRunStatus.RUNNING,
      result: TestRunResult.PENDING,
      startedAt: new Date(),
      environmentId: seededIds.environment,
      browserEngine: BrowserEngine.CHROMIUM,
      testWorkersCount: 1,
      targetProjectId: seededIds.targetProject,
      testCases: {
        create: [
          {
            testCaseId: seededIds.testCase,
            testSuiteId: seededIds.testSuite,
            status: TestRunTestCaseStatus.RUNNING,
            result: TestRunTestCaseResult.UNTESTED,
          },
        ],
      },
    },
  })
}

export async function seedDashboardAttentionMetrics(): Promise<void> {
  await prisma.testCaseMetrics.upsert({
    where: { testCaseId: seededIds.testCase },
    create: {
      testCaseId: seededIds.testCase,
      targetProjectId: seededIds.targetProject,
      isRepeatedlyFailing: true,
      isFlaky: true,
      failureRate: 0.5,
      totalRecentRuns: 4,
      failedRecentRuns: 2,
      lastExecutedAt: new Date(),
      lastFailedAt: new Date(),
    },
    update: {
      isRepeatedlyFailing: true,
      isFlaky: true,
      failureRate: 0.5,
      totalRecentRuns: 4,
      failedRecentRuns: 2,
      lastExecutedAt: new Date(),
      lastFailedAt: new Date(),
    },
  })

  await prisma.testSuiteMetrics.upsert({
    where: { testSuiteId: seededIds.testSuite },
    create: {
      testSuiteId: seededIds.testSuite,
      targetProjectId: seededIds.targetProject,
      lastExecutedAt: null,
    },
    update: {
      lastExecutedAt: null,
    },
  })

  await prisma.dashboardMetrics.deleteMany({ where: { targetProjectId: seededIds.targetProject } })
  await prisma.dashboardMetrics.create({
    data: {
      failedRecentRunsCount: 1,
      repeatedlyFailingTestsCount: 1,
      flakyTestsCount: 1,
      suitesNotExecutedRecentlyCount: 1,
      targetProjectId: seededIds.targetProject,
    },
  })
}

export async function findModuleByName(name: string) {
  return prisma.module.findFirst({ where: { name } })
}

export async function findTestRunById(id: string) {
  return prisma.testRun.findUnique({ where: { id } })
}

export async function findTagByName(name: string) {
  return prisma.tag.findFirst({ where: { name } })
}

export async function findEnvironmentByName(name: string) {
  return prisma.environment.findFirst({ where: { name } })
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect()
}
