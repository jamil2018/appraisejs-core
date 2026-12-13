import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

export const managedJourneyIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/)

export const managedJourneyStateHashSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)

export const managedJourneyStateRequest = z
  .object({
    journeyId: managedJourneyIdSchema,
    expectedStateHash: managedJourneyStateHashSchema,
  })
  .strict()

export async function runManagedJourneyAction<T extends { journeyId: string }>(options: {
  input: unknown
  schema: z.ZodType<T>
  execute: (value: T & { targetProjectId: string }) => Promise<unknown>
  invalid: string
  failed: string
  logLabel?: string
  revalidate?: 'detail' | 'both' | ((value: T, projectId: string) => Promise<void> | void)
}): Promise<ActionResponse> {
  try {
    const value = options.schema.parse(options.input)
    const project = await requireActiveProjectForMutation()
    const result = await options.execute({ ...value, targetProjectId: project.id })
    if (options.revalidate === 'both') {
      revalidatePath('/quality-journeys')
      revalidatePath(`/quality-journeys/${value.journeyId}`)
    } else if (options.revalidate === 'detail') {
      revalidatePath(`/quality-journeys/${value.journeyId}`)
    } else if (typeof options.revalidate === 'function') {
      await options.revalidate(value, project.id)
    }
    return { success: true, status: 200, data: result }
  } catch (error) {
    if (error instanceof z.ZodError) return { success: false, status: 400, error: options.invalid }
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    if (options.logLabel) {
      console.error(options.logLabel, {
        kind: error instanceof Error ? error.name : typeof error,
        frames:
          error instanceof Error
            ? error.stack
                ?.split('\n')
                .slice(1)
                .filter(line => line.includes('/src/'))
                .slice(0, 3)
            : [],
      })
    }
    return { success: false, status: 500, error: options.failed }
  }
}
