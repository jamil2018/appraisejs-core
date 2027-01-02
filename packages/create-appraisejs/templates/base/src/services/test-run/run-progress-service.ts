import { isNativeJourneyPermissionScope } from '@/lib/engine-native/managed-policy-scope'
import { isNativeCredentialLoginScope } from '@/lib/engine-native/credential-login-scope'
import prisma from '@/config/db-config'
import { processManager } from '@/lib/test-run/process-manager'
import { answeredRunPermission } from './run-permission-service'
import { readNativePendingRunPermission } from '@/services/engine-native/native-run-permission-service'
import {
  readLiveRunProgress,
  readRunPermission,
  runProgressCaseKey,
  type LiveRunProgressCase,
  type RunCaseState,
  type RunProgress,
} from '@/lib/test-run/run-progress'

function isTerminalRun(status: RunProgress['status']) {
  return status === 'COMPLETED' || status === 'CANCELLED'
}

function caseState(
  status: string,
  result: string,
  hasLiveSteps: boolean,
  runStatus: RunProgress['status'],
): RunCaseState {
  if (status === 'CANCELLED') return 'CANCELLED'
  if (status === 'COMPLETED') {
    if (result === 'PASSED' || result === 'FAILED') return result
    return 'NO_RESULT'
  }
  if (isTerminalRun(runStatus)) return 'NO_RESULT'
  if (status === 'RUNNING' || hasLiveSteps) return 'RUNNING'
  return 'QUEUED'
}

export async function readTestRunProgress(
  runId: string,
  targetProjectId: string,
  selectedCase?: string | null,
): Promise<RunProgress | null> {
  const run = await prisma.testRun.findFirst({
    where: { targetProjectId, OR: [{ runId }, { id: runId }] },
    select: {
      id: true,
      runId: true,
      name: true,
      status: true,
      result: true,
      engineNativeQualification: { select: { policyScope: true } },
      testCases: {
        select: {
          id: true,
          testCaseId: true,
          testSuiteId: true,
          status: true,
          result: true,
          testCase: { select: { title: true } },
          reportTestCases: {
            where: {
              report: { targetProjectId, testRun: { OR: [{ runId }, { id: runId }] } },
              reportScenarioId: { not: null },
            },
            orderBy: [{ report: { createdAt: 'desc' } }, { id: 'desc' }],
            take: 1,
            select: { reportScenario: { select: { name: true } } },
          },
        },
        orderBy: [{ testCase: { title: 'asc' } }, { id: 'asc' }],
      },
    },
  })
  if (!run) return null

  const lines = isTerminalRun(run.status) ? [] : (processManager.get(run.runId)?.output.stdout ?? [])
  const live = readLiveRunProgress(lines)
  const liveByCase = new Map(
    run.testCases.map(item => [item.id, live.get(runProgressCaseKey(item.testCaseId, item.testSuiteId))]),
  )
  const cases = run.testCases.map(item => {
    const observed = liveByCase.get(item.id)
    const state = caseState(item.status, item.result, Boolean(observed), run.status)
    return {
      id: item.id,
      title: item.reportTestCases[0]?.reportScenario?.name ?? (observed?.title || item.testCase.title),
      state,
      currentStep:
        state === 'RUNNING'
          ? [...(observed?.steps.values() ?? [])].find(step => step.state === 'RUNNING')?.label
          : undefined,
    }
  })
  const target =
    cases.find(item => item.id === selectedCase) ??
    cases.find(item => item.currentStep) ??
    cases.find(item => item.state === 'RUNNING') ??
    cases.find(item => item.state === 'FAILED') ??
    cases[0]
  const selected = target ? await readSelectedCase(run, target, liveByCase.get(target.id), targetProjectId) : null
  const permission =
    run.status !== 'RUNNING'
      ? undefined
      : run.engineNativeQualification
        ? isNativeJourneyPermissionScope(run.engineNativeQualification.policyScope) ||
          isNativeCredentialLoginScope(run.engineNativeQualification.policyScope)
          ? await readNativePendingRunPermission(prisma, run.runId, targetProjectId)
          : undefined
        : readRunPermission(lines)
  return {
    name: run.name,
    status: run.status,
    result: run.result,
    cases,
    selected,
    ...(permission &&
      !answeredRunPermission(run.runId, permission.requestId) && {
        permission,
        permissionTest: run.testCases.find(item => item.testCaseId === permission.caseId)?.testCase.title,
      }),
  }
}

async function readSelectedCase(
  run: { id: string; status: RunProgress['status'] },
  testCase: RunProgress['cases'][number],
  live: LiveRunProgressCase | undefined,
  targetProjectId: string,
): Promise<RunProgress['selected']> {
  const report =
    isTerminalRun(run.status) || ['PASSED', 'FAILED', 'NO_RESULT'].includes(testCase.state)
      ? await readCaseReport(run.id, testCase.id, targetProjectId)
      : null
  const scenario = report?.reportScenario
  if (scenario) {
    return {
      id: testCase.id,
      title: scenario.name,
      source: 'report',
      totalSteps: scenario.steps.length,
      steps: scenario.steps.map((step, index) => ({
        index,
        label: step.name,
        state: step.status,
        error: step.errorMessage?.slice(0, 1500) || undefined,
      })),
    }
  }
  return {
    id: testCase.id,
    title: testCase.title,
    source: live ? 'live' : null,
    totalSteps: live?.totalSteps ?? 0,
    steps: live ? [...live.steps.values()].sort((left, right) => left.index - right.index) : [],
  }
}

function readCaseReport(runId: string, testCaseId: string, targetProjectId: string) {
  return prisma.reportTestCase.findFirst({
    where: {
      testRunTestCaseId: testCaseId,
      report: { testRunId: runId, targetProjectId },
      reportScenarioId: { not: null },
    },
    orderBy: [{ report: { createdAt: 'desc' } }, { id: 'desc' }],
    select: {
      reportScenario: {
        select: {
          name: true,
          steps: {
            where: { hidden: false },
            orderBy: [{ order: 'asc' }, { id: 'asc' }],
            select: { name: true, status: true, errorMessage: true },
          },
        },
      },
    },
  })
}
