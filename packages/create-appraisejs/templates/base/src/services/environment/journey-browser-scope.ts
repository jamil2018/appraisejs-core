import type { Environment } from '@prisma/client'
import { analysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'

export function enrollJourneyDesigner(projectId: string) {
  return process.env.APPRAISE_JOURNEY_DESIGN_PROJECTS?.split(',').some(id => id.trim() === projectId)
}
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
