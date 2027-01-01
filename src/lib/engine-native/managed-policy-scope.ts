import { z } from 'zod'
import type { NativeEngine } from './artifact'

export const nativeHttpsOwnedPolicy = 'owned-loopback-ca-v1'
export const nativeHttpsPermissionScope = 'https-loopback-per-request-v1'
export const nativeJourneyPolicyScopeSchema = z.enum([
  'http-loopback-per-request-v1',
  'https-loopback-per-request-v1',
  'https-loopback-origin-method-v1',
  'https-loopback-get-head-v1',
])
export type NativeJourneyPolicyScope = z.infer<typeof nativeJourneyPolicyScopeSchema>

export function isNativeJourneyPermissionScope(scope: unknown): boolean {
  return scope === 'http-loopback-per-request-v1' || scope === nativeHttpsPermissionScope
}
export function isNativeHttpsPolicyScope(scope: unknown): boolean {
  return (
    scope === nativeHttpsPermissionScope ||
    scope === 'https-loopback-origin-method-v1' ||
    scope === 'https-loopback-get-head-v1'
  )
}
export function ownedNativeJourneyPolicyScope(
  engine: NativeEngine,
  permission: boolean,
  https: boolean,
): NativeJourneyPolicyScope | undefined {
  if (!https) return permission ? 'http-loopback-per-request-v1' : undefined
  return permission
    ? nativeHttpsPermissionScope
    : engine === 'playwright'
      ? 'https-loopback-origin-method-v1'
      : 'https-loopback-get-head-v1'
}
