import { z } from 'zod'
import type { NativeEngine } from './artifact'

export const nativeHttpsOwnedPolicy = 'owned-loopback-ca-v1'
export const nativeDirectHttpsPolicy = 'authorized-request-v1'
export const nativeDirectHttpsReadScope = 'https-direct-authorized-read-v1'
export const nativeDirectHttpsPermissionScope = 'https-direct-authorized-per-request-v1'
export const nativeDirectSessionReadScope = 'https-direct-session-authorized-read-v1'
export const nativeDirectSessionPermissionScope = 'https-direct-session-authorized-per-request-v1'
export const nativeHttpsPermissionScope = 'https-loopback-per-request-v1'
export const nativeJourneyPolicyScopeSchema = z.enum([
  'http-loopback-per-request-v1',
  'https-loopback-per-request-v1',
  'https-loopback-origin-method-v1',
  'https-loopback-get-head-v1',
  nativeDirectHttpsReadScope,
  nativeDirectHttpsPermissionScope,
  nativeDirectSessionReadScope,
  nativeDirectSessionPermissionScope,
])
export type NativeJourneyPolicyScope = z.infer<typeof nativeJourneyPolicyScopeSchema>

export function isNativeJourneyPermissionScope(scope: unknown): boolean {
  return (
    scope === 'http-loopback-per-request-v1' ||
    scope === nativeHttpsPermissionScope ||
    scope === nativeDirectHttpsPermissionScope ||
    scope === nativeDirectSessionPermissionScope
  )
}
export function isNativeDirectSessionScope(scope: unknown): boolean {
  return scope === nativeDirectSessionReadScope || scope === nativeDirectSessionPermissionScope
}
export function isNativeDirectHttpsPolicyScope(scope: unknown): boolean {
  return (
    isNativeDirectSessionScope(scope) ||
    scope === nativeDirectHttpsReadScope ||
    scope === nativeDirectHttpsPermissionScope
  )
}
export function isNativeHttpsPolicyScope(scope: unknown): boolean {
  return (
    isNativeDirectHttpsPolicyScope(scope) ||
    scope === nativeHttpsPermissionScope ||
    scope === 'https-loopback-origin-method-v1' ||
    scope === 'https-loopback-get-head-v1'
  )
}
export function ownedNativeJourneyPolicyScope(
  engine: NativeEngine,
  permission: boolean,
  https: boolean,
  direct = false,
  session = false,
): NativeJourneyPolicyScope | undefined {
  if (session && !direct) throw Error('Direct session requires distinct direct HTTPS admission.')
  if (direct) {
    if (!https) throw Error('Direct native HTTPS requires HTTPS.')
    return session
      ? permission
        ? nativeDirectSessionPermissionScope
        : nativeDirectSessionReadScope
      : permission
        ? nativeDirectHttpsPermissionScope
        : nativeDirectHttpsReadScope
  }
  if (!https) return permission ? 'http-loopback-per-request-v1' : undefined
  return permission
    ? nativeHttpsPermissionScope
    : engine === 'playwright'
      ? 'https-loopback-origin-method-v1'
      : 'https-loopback-get-head-v1'
}
