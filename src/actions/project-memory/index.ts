'use server'
import { z } from 'zod'
import { access, viewFor, change } from '@/services/project-memory/access'
import { decisionSchema } from '@/services/project-memory/contracts'
import { authorize, ask, revoke } from '@/services/project-memory/consent'
import type { Context, Decision, ReviewDecision, RequestScope } from '@/services/project-memory/types'

async function guarded<T>(work: () => Promise<T>) {
  try {
    return await work()
  } catch (error) {
    return {
      error:
        error instanceof z.ZodError
          ? 'Check the fields and route. Leave out secrets and personal details.'
          : 'Request unavailable. Check this project, account and sources, then refresh.',
    }
  }
}
export async function loadMemory(context: Context) {
  return guarded(async () => viewFor(await access(context), true))
}
export async function olderMemory(context: Context, cursor: string) {
  return guarded(async () => viewFor(await access(context), false, z.string().length(64).parse(cursor)))
}
export async function decideMemory(context: Context, input: Decision) {
  return guarded(async () => change(await access(context), decisionSchema.parse(input)))
}
export async function reviewCorrection(context: Context, input: ReviewDecision) {
  const id = z.string().length(64)
  const schema = z.object({ binding: id, choice: z.enum(['keep', 'replace']), priorId: id, candidateId: id }).strict()
  return guarded(async () => change(await access(context), schema.parse(input)))
}
export async function forgetMemory(context: Context, forget: string, binding: string, before?: string) {
  return guarded(async () =>
    change(await access(context), { forget, binding, before: z.string().length(64).optional().parse(before) }),
  )
}
export async function authorizeMemory(context: Context, request: RequestScope) {
  return guarded(() => authorize(context, request))
}
export async function revokeMemory(_context: Context, token: string) {
  revoke(token)
}
export async function askMemory(context: Context, request: RequestScope, token: string) {
  return guarded(() => ask(context, request, token))
}
