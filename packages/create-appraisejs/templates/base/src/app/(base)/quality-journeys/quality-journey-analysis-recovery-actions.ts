'use server'

import { disconnectJourneyAccess, journeySignIn, signInRequest } from '@/services/coordinator/journey-sign-in'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import prisma from '@/config/db-config'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import {
  getAppManagedAnalysisInterruption,
  issueAppManagedAnalysisInterruption,
} from '@/services/coordinator/app-managed-analysis-interruption'
import {
  getAppManagedAnalysisRetainedRecovery,
  recoverAppManagedAnalysisRetained,
} from '@/services/coordinator/app-managed-analysis-retained-recovery'
import {
  getAppManagedAnalysisCorrection,
  issueAppManagedAnalysisCorrection,
} from '@/services/coordinator/app-managed-analysis-correction'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const scope = z.object({ journeyId: z.string().min(1).max(200), expectedStateHash: digest }).strict()
const choice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('interrupted'), attemptId: z.string().min(1).max(200), failureHash: digest }).strict(),
  z.object({ kind: z.literal('saved'), attemptId: z.string().min(1).max(200), candidateHash: digest }).strict(),
  z
    .object({
      kind: z.enum(['collision', 'environment']),
      attemptId: z.string().min(1).max(200),
      failureHash: digest,
      reuseProposalHash: digest,
    })
    .strict(),
  z.object({ kind: z.literal('browser'), attemptId: z.string().min(1).max(200), failureHash: digest }).strict(),
  z.object({ kind: z.literal('replacement'), attemptId: z.string().min(1).max(200), failureHash: digest }).strict(),
])
export type AnalysisRecoveryChoice = z.infer<typeof choice>

export async function readJourneyAnalysisRecovery(input: unknown): Promise<AnalysisRecoveryChoice | null> {
  const request = scope.parse(input)
  const project = await requireActiveProjectForMutation()
  const binding = { ...request, targetProjectId: project.id }
  const saved = await getAppManagedAnalysisRetainedRecovery(binding)
  if (saved) return { kind: 'saved', attemptId: saved.attemptId, candidateHash: saved.candidateHash }
  const replacement = await getAppManagedAnalysisCorrection(binding)
  if (replacement?.browserRetry)
    return { kind: 'browser', attemptId: replacement.attemptId, failureHash: replacement.failureHash }
  if (replacement?.reuseProposalHash)
    return {
      kind: replacement.environmentTrace ? 'environment' : 'collision',
      attemptId: replacement.attemptId,
      failureHash: replacement.failureHash,
      reuseProposalHash: replacement.reuseProposalHash,
    }
  if (replacement)
    return { kind: 'replacement', attemptId: replacement.attemptId, failureHash: replacement.failureHash }
  const interrupted = await getAppManagedAnalysisInterruption(binding)
  return interrupted
    ? { kind: 'interrupted', attemptId: interrupted.attemptId, failureHash: interrupted.failureHash }
    : null
}

export async function resumeJourneyAnalysis(input: unknown) {
  try {
    const { recovery, ...request } = scope.extend({ recovery: choice }).strict().parse(input)
    const project = await requireActiveProjectForMutation()
    const binding = { ...request, targetProjectId: project.id }
    if (recovery.kind === 'saved') {
      await recoverAppManagedAnalysisRetained({
        ...binding,
        attemptId: recovery.attemptId,
        candidateHash: recovery.candidateHash,
      })
    } else {
      const issue =
        recovery.kind === 'interrupted' ? issueAppManagedAnalysisInterruption : issueAppManagedAnalysisCorrection
      const issuance = await issue({
        ...binding,
        attemptId: recovery.attemptId,
        failureHash: recovery.failureHash,
        ...(recovery.kind === 'browser' && { browserRetry: true as const }),
        ...('reuseProposalHash' in recovery && { reuseProposalHash: recovery.reuseProposalHash }),
      })
      scheduleAppManagedJourneyContinuation({ ...binding, expectedStateHash: issuance.expectedStateHash })
    }
    revalidatePath('/quality-journeys/' + request.journeyId)
    return { success: true }
  } catch (error) {
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return { success: false, error: 'Couldn’t resume the criteria review. Refresh to check the current status.' }
  }
}

export async function signInForJourney(value: unknown) {
  try {
    const project = await requireActiveProjectForMutation()
    const input = signInRequest.parse(value)
    const data = await journeySignIn(trustedHumanCoordinatorSession, project.id, input, prisma)
    return { data }
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message === 'RETURN_TO_APP'
          ? 'Return to the selected app and close any extra tabs before continuing.'
          : error instanceof Error && error.message === 'Could not create the local automation account.'
            ? 'Could not save the test account. Check your system credential store or continue without saving.'
            : 'Could not update sign-in. Refresh this Journey and check the sign-in window.',
    }
  }
}

export async function disconnectJourneySession(value: unknown) {
  try {
    const project = await requireActiveProjectForMutation()
    const { journeyId, id } = z.object({ journeyId: signInRequest.shape.journeyId, id: z.guid() }).strict().parse(value)
    await disconnectJourneyAccess(
      trustedHumanCoordinatorSession,
      { journeyId, targetProjectId: project.id },
      id,
      prisma,
    )
    revalidatePath('/quality-journeys/' + journeyId)
    return { success: true }
  } catch {
    return { success: false }
  }
}
