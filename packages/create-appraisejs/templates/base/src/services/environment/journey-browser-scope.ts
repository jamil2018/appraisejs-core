import type { Environment } from '@prisma/client'
import { analysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'

export const browserFields = {
  id: true,
  baseUrl: true,
  scopeVersion: true,
  credentialState: true,
  username: true,
  passwordEnvironmentVariable: true,
  discoveryAuthTransitPolicyJson: true,
} as const
export function anonymousBrowserScope(env: Pick<Environment, keyof typeof browserFields>) {
  if (
    env.credentialState !== 'NONE' ||
    env.username ||
    env.passwordEnvironmentVariable ||
    env.discoveryAuthTransitPolicyJson
  )
    return
  return analysisBrowserGrant.safeParse({ environmentId: env.id, scopeVersion: env.scopeVersion, baseUrl: env.baseUrl })
    .data
}

// A new Journey always starts without a browser session or saved credentials.
// An environment with automation credentials can still have public pages.
export function journeyStartScope(env: Pick<Environment, 'id' | 'baseUrl' | 'scopeVersion'>) {
  return analysisBrowserGrant.safeParse({ environmentId: env.id, scopeVersion: env.scopeVersion, baseUrl: env.baseUrl })
    .data
}
