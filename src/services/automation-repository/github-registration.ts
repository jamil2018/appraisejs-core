import { z } from 'zod'
import { ServiceError } from '@/services/shared/errors'

export const githubAuth = 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev'
const grant = z.object({
  installation: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional(),
  access_token: z.string().min(1).max(1024),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).max(4096),
  refresh_token_expires_in: z.number().int().positive(),
})

function unavailable(): never {
  throw new ServiceError('GitHub sign-in is unavailable. Try again later or choose Local Git.', 'INTERNAL', 503)
}

export async function checkGithubAuth() {
  const response = await fetch(githubAuth + '/health', {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  }).catch(unavailable)
  const health = await response.json().catch(unavailable)
  if (!response.ok || health?.service !== 'appraisejs-github-auth' || health.version !== 1) unavailable()
}

export async function githubGrant(data: { ticket: string; verifier: string; state: string } | { refresh: string }) {
  const response = await fetch(githubAuth + ('ticket' in data ? '/github/exchange' : '/github/refresh'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  }).catch(unavailable)
  if (response.status === 400 || response.status === 401)
    throw new ServiceError('GitHub authorization expired. Reconnect GitHub.', 'UNAUTHORIZED', 401)
  if (!response.ok) unavailable()
  const result = grant.safeParse(await response.json().catch(unavailable))
  if (!result.success) unavailable()
  return result.data
}
