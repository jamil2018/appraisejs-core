'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { reconnectDiscoveryBrowser } from '@/services/coordinator/quality-journey-discovery-browser-reconnect'
import { sealManagedScoutEvidenceReview } from '@/services/coordinator/app-managed-discovery-evidence'
import { requireActiveProject, requireActiveProjectForMutation } from '@/lib/active-project'
import {
  authorizeQualityJourneyDiscoveryBrowserExactReturn,
  captureQualityJourneyDiscoveryBrowserReceipt,
  closeQualityJourneyDiscoveryBrowserSession,
  confirmQualityJourneyDiscoveryBrowserAccess,
  logoutQualityJourneyDiscoveryBrowserSession,
  markQualityJourneyDiscoveryBrowserMissingAccess,
  readAnonymousDiscoveryBrowserPreview,
  replaceQualityJourneyDiscoveryBrowserContext,
  revokeQualityJourneyDiscoveryBrowserSession,
  startQualityJourneyDiscoveryBrowserSession,
} from '@/services/coordinator/quality-journey-discovery-browser-service'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/)
const route = z.string().trim().min(1).max(2_000).regex(/^\//)
const binding = z.object({ journeyId: id, discoveryRevisionId: id }).strict()
const start = binding
  .extend({
    workItemId: id,
    environmentId: id,
    routeId: route,
    accessMode: z.enum(['ANONYMOUS', 'AUTHENTICATED_INTENT']),
    authFlowId: id.optional(),
    ttlSeconds: z.number().int().min(30).max(900).optional(),
  })
  .strict()
const session = binding.extend({ sessionId: id }).strict()
const capture = session.extend({ snapshotId: id }).strict()
const managedReview = binding.extend({ reviewHash: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict()

function failure(error: unknown): ActionResponse {
  if (error instanceof z.ZodError) return { status: 400, success: false, error: 'Invalid Journey request.' }
  return error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
}

export async function readJourneyBrowserPreviewAction(input: unknown) {
  const parsed = binding.extend({ projectId: id }).safeParse(input)
  if (!parsed.success) return null
  const scope = parsed.data
  const project = await requireActiveProject(scope.projectId)
  if (project.id !== scope.projectId) return null
  return readAnonymousDiscoveryBrowserPreview({ ...scope, targetProjectId: project.id })
}

async function mutate<T>(
  input: unknown,
  schema: z.ZodType<T>,
  operation: (value: T & { targetProjectId: string }) => Promise<unknown>,
): Promise<ActionResponse> {
  try {
    const value = schema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await operation({ ...value, targetProjectId: project.id })
    const journeyId = (value as { journeyId: string }).journeyId
    revalidatePath(`/quality-journeys/${journeyId}`)
    return { status: 200, success: true, data: result }
  } catch (error) {
    return failure(error)
  }
}

export async function reconnectQualityJourneyDiscoveryBrowserAction(input: unknown): Promise<ActionResponse> {
  try {
    const scope = binding.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await reconnectDiscoveryBrowser({ ...scope, targetProjectId: project.id })
    return { status: 200, success: true, data: result }
  } catch (error) {
    return failure(error)
  }
}

export async function startQualityJourneyDiscoveryBrowserAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, start, value => startQualityJourneyDiscoveryBrowserSession(value))
}

export async function confirmQualityJourneyDiscoveryBrowserAccessAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, session, value => confirmQualityJourneyDiscoveryBrowserAccess(value))
}

/** Human approval triggers the one exact return in the owned browser. The
 * client can name no URL, origin, route, credential, or browser state. */
export async function authorizeQualityJourneyDiscoveryBrowserExactReturnAction(
  input: unknown,
): Promise<ActionResponse> {
  return mutate(input, session, async value => {
    const result = await authorizeQualityJourneyDiscoveryBrowserExactReturn(value)
    if (result.return !== 'RETURN_COMMITTED') throw new ServiceError('Exact return did not commit.', 'CONFLICT')
    return { return: 'RETURN_COMMITTED', session: result.session }
  })
}

export async function captureQualityJourneyDiscoveryBrowserReceiptAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, capture, value =>
    captureQualityJourneyDiscoveryBrowserReceipt(value, undefined, { managedManual: true }),
  )
}

export async function sealManagedScoutEvidenceReviewAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, managedReview, value => sealManagedScoutEvidenceReview(value))
}

export async function markQualityJourneyDiscoveryBrowserMissingAccessAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, session, value => markQualityJourneyDiscoveryBrowserMissingAccess(value))
}

export async function logoutQualityJourneyDiscoveryBrowserAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, session, value => logoutQualityJourneyDiscoveryBrowserSession(value))
}

export async function revokeQualityJourneyDiscoveryBrowserAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, session, value => revokeQualityJourneyDiscoveryBrowserSession(value))
}

export async function replaceQualityJourneyDiscoveryBrowserContextAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, session, value => replaceQualityJourneyDiscoveryBrowserContext(value))
}

export async function closeQualityJourneyDiscoveryBrowserAction(input: unknown): Promise<ActionResponse> {
  return mutate(input, session, value => closeQualityJourneyDiscoveryBrowserSession(value))
}
