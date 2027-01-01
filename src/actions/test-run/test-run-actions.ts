'use server'
import {
  nativeSessionIdentityGrantSchema,
  type NativeSessionIdentityGrant,
} from '@/lib/engine-native/native-session-artifact-support'

import { testRunSchema } from '@/constants/form-opts/test-run-form-opts'
import { ActionResponse } from '@/types/form/actionHandler'
import { z } from 'zod'
import { nativeApiClientGrantSchema, type NativeApiClientGrant } from '@/lib/engine-native/native-api-client-contract'
import { revalidatePath } from 'next/cache'
import {
  cancelTestRunService,
  checkTraceViewerStatusService,
  createTestRunFromValidatedValue,
  prepareNativeFixtureRunSource,
  startNativeFixtureRunFromValue,
  deleteTestRunsByIds,
  getTestRunLogsService,
  getTestRunByIdOrThrow,
  isTestRunNameTaken,
  listTestRuns,
  listTestSuiteTestCases,
  spawnTraceViewerService,
} from '@/services/test-run/test-run-service'
import { reportByteVerificationMessage } from '@/services/test-run/journey-report-seal'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import { RuntimeCapsuleTestRunService } from '@/services/test-run/runtime-capsule-test-run-service'
import { runProjectAction } from '@/actions/project-action-response'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import { requireActiveProjectForMutation } from '@/lib/active-project'

export async function getAllTestRunsAction(
  filter?: string,
  page?: { cursor?: string; limit?: number; moduleId?: string; q?: string },
  targetProjectId?: string,
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(targetProjectId)
    const testRuns = page ? await listTestRuns(project.id, filter, page) : await listTestRuns(project.id, filter)
    return {
      data: testRuns,
    }
  }, unknownErrorToActionResponse)
}

export async function getTestRunByIdAction(id: string, targetProjectId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(targetProjectId)
    const testRun = await getTestRunByIdOrThrow(id, project.id)
    if (testRun.evidenceHealth === 'valid' && (testRun.status === 'COMPLETED' || testRun.status === 'CANCELLED')) {
      const evidence = await summarizeRunEvidence(testRun.runId, undefined, undefined, {
        id: testRun.id,
        targetProjectId: project.id,
      })
      const verification = evidence.reportByteVerification
      const reportVerificationNote =
        verification && (verification === 'mismatch' || evidence.evidenceHealth === 'valid')
          ? reportByteVerificationMessage[verification]
          : undefined
      return {
        data: { ...testRun, evidenceHealth: evidence.evidenceHealth, reportVerificationNote },
      }
    }
    return {
      data: testRun,
    }
  })
}

export async function deleteTestRunAction(id: string[]): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    await deleteTestRunsByIds(id, project.id)

    revalidatePath('/test-runs')
    revalidatePath('/')
    return {
      message: 'Test run(s) deleted successfully',
    }
  })
}

export async function getAllTestSuiteTestCasesAction(targetProjectId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation(targetProjectId)
    const testSuiteTestCases = await listTestSuiteTestCases(project.id)
    return {
      data: testSuiteTestCases,
    }
  }, unknownErrorToActionResponse)
}

export async function getTestRunLogsAction(testRunId: string, targetProjectId?: string): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation(targetProjectId)
    await getTestRunByIdOrThrow(testRunId, project.id)
    const logs = await getTestRunLogsService(testRunId, project.id)

    return {
      status: 200,
      success: true,
      data: logs,
    }
  } catch (error) {
    console.error(`[TestRunAction] Error retrieving logs for testRunId: ${testRunId}:`, error)
    return unknownErrorToActionResponse(error)
  }
}

export async function createTestRunAction(
  _prev: unknown,
  value: z.infer<typeof testRunSchema>,
  _id?: string,
  scope?: { projectId: string; moduleId: string },
): Promise<ActionResponse> {
  try {
    testRunSchema.parse(value)

    const project = await requireActiveProjectForMutation(scope?.projectId)
    if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
      throw new ServiceError('Prepare and review the selected native source before starting a run.', 'CONFLICT', 409)
    const result = await createTestRunFromValidatedValue(value, project.id, scope?.moduleId)
    await new RuntimeCapsuleTestRunService().startIndependentAuthored({ testRunDbId: result.id })

    return {
      status: 200,
      success: true,
      message: 'Test run created successfully',
      data: { testRunId: result.runId, id: result.id },
    }
  } catch (error) {
    console.error('Error creating test run:', error)
    if (error instanceof ServiceError) {
      return serviceErrorToActionResponse(error)
    }
    return unknownErrorToActionResponse(error)
  }
}

export async function prepareNativeTestRunAction(
  value: unknown,
  scope: { projectId: string; moduleId?: string; independentTarget?: boolean },
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const parsed = testRunSchema.parse(value)
    const project = await requireActiveProjectForMutation(scope.projectId)
    return {
      data: await prepareNativeFixtureRunSource(parsed, project.id, scope.moduleId, scope.independentTarget === true),
    }
  }, unknownErrorToActionResponse)
}
export async function createNativeTestRunAction(
  value: unknown,
  artifactHash: string,
  requestId: string,
  scope: {
    projectId: string
    moduleId?: string
    independentTargetHash?: string
    approveDataChanges?: boolean
    credentialTargetHash?: string
    sessionIdentities?: NativeSessionIdentityGrant
    apiClientIdentities?: NativeApiClientGrant
  },
): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const parsed = testRunSchema.parse(value)
    const hash = z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .parse(artifactHash)
    const request = z.guid().parse(requestId)
    const project = await requireActiveProjectForMutation(scope.projectId)
    const targetHash = z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional()
      .parse(scope.independentTargetHash)
    const sessionGrant = nativeSessionIdentityGrantSchema.optional().safeParse(scope.sessionIdentities)
    if (!sessionGrant.success) throw Error('Native session identity input is invalid.')
    const grant = nativeApiClientGrantSchema.optional().safeParse(scope.apiClientIdentities)
    if (!grant.success) throw new ServiceError('Invalid private API client approval.', 'VALIDATION', 400)
    const run = await startNativeFixtureRunFromValue(
      parsed,
      project.id,
      hash,
      request,
      scope.moduleId,
      targetHash,
      scope.approveDataChanges === true,
      z
        .string()
        .regex(/^sha256:[a-f0-9]{64}$/)
        .optional()
        .parse(scope.credentialTargetHash),
      sessionGrant.data,
      grant.data,
    )
    revalidatePath('/test-runs')
    return { data: { testRunId: run.runId, id: run.id } }
  }, unknownErrorToActionResponse)
}

export async function checkTraceViewerStatusAction(testRunId: string, testCaseId: string): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation()
    await getTestRunByIdOrThrow(testRunId, project.id)
    const outcome = await checkTraceViewerStatusService(testRunId, testCaseId)

    if (outcome.kind === 'test_run_not_found') {
      return {
        status: 404,
        success: false,
        error: 'Test run not found',
      }
    }

    if (outcome.kind === 'test_case_not_in_run') {
      return {
        status: 404,
        success: false,
        error: 'Test scenario not found in this test run',
      }
    }

    return {
      status: 200,
      success: true,
      data: {
        isRunning: outcome.isRunning,
        processName: outcome.processName,
      },
    }
  } catch (error) {
    console.error(
      `[TestRunAction] Error checking trace viewer status for testRunId: ${testRunId}, testCaseId: ${testCaseId}:`,
      error,
    )
    return unknownErrorToActionResponse(error)
  }
}

export async function spawnTraceViewerAction(testRunId: string, testCaseId: string): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation()
    await getTestRunByIdOrThrow(testRunId, project.id)
    const outcome = await spawnTraceViewerService(testRunId, testCaseId)

    if (outcome.kind === 'test_run_not_found') {
      return {
        status: 404,
        success: false,
        error: 'Test run not found',
      }
    }

    if (outcome.kind === 'test_case_not_in_run') {
      return {
        status: 404,
        success: false,
        error: 'Test scenario not found in this test run',
      }
    }

    if (outcome.kind === 'no_trace_path') {
      return {
        status: 400,
        success: false,
        error: 'No trace path available for this test scenario',
      }
    }

    if (outcome.kind === 'trace_file_missing') {
      return {
        status: 404,
        success: false,
        error: `Trace file not found at path: ${outcome.path}`,
      }
    }

    return {
      status: 200,
      success: true,
      message: 'Trace viewer launched successfully',
      data: {
        processName: outcome.processName,
      },
    }
  } catch (error) {
    console.error(
      `[TestRunAction] Error spawning trace viewer for testRunId: ${testRunId}, testCaseId: ${testCaseId}:`,
      error,
    )
    return unknownErrorToActionResponse(error)
  }
}

export async function cancelTestRunAction(testRunId: string): Promise<ActionResponse> {
  try {
    const project = await requireActiveProjectForMutation()
    await getTestRunByIdOrThrow(testRunId, project.id)
    const outcome = await cancelTestRunService(testRunId)

    if (outcome.kind === 'not_found') {
      return {
        status: 404,
        success: false,
        error: 'Test run not found',
      }
    }

    if (outcome.kind === 'invalid_state') {
      return {
        status: 400,
        success: false,
        error: outcome.message,
      }
    }

    if (outcome.kind === 'already_cancelling') {
      return {
        status: 200,
        success: true,
        message: 'Test run cancellation is already in progress',
      }
    }

    if (outcome.kind === 'cancelled_no_process') {
      return {
        status: 200,
        success: true,
        message: 'Test run cancelled successfully',
      }
    }

    revalidatePath('/test-runs')
    revalidatePath(`/test-runs/${testRunId}`)

    return {
      status: 200,
      success: true,
      message: 'Test run stopped successfully',
    }
  } catch (error) {
    console.error(`[TestRunAction] Error stopping test run ${testRunId}:`, error)
    return unknownErrorToActionResponse(error)
  }
}

export async function checkTestRunNameUniqueAction(name: string, excludeId?: string): Promise<ActionResponse> {
  return runProjectAction(async () => {
    const project = await requireActiveProjectForMutation()
    const nameExists = await isTestRunNameTaken(name, project.id, excludeId)
    return {
      data: { isUnique: !nameExists },
    }
  }, unknownErrorToActionResponse)
}
