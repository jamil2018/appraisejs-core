import { z } from 'zod'

/**
 * A browser session is an explicit resource, not a mutable global profile.
 * It owns a fresh native context/driver. Identity references are opaque names
 * chosen during review; they resolve only in the actual invocation.
 */
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/)
const identityRef = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/)
const path = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]{0,159}$/)
  .refine(p => !p.includes('//') && !p.split('/').some(s => s === '.' || s === '..'))
const selector = z.string().regex(/^(?:#[A-Za-z_][A-Za-z0-9_-]*|\[name="[A-Za-z_][A-Za-z0-9_-]*"\])$/)
const formField = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,39}$/)

const identity = z
  .object({
    ref: identityRef,
    loginPath: path,
    submitPath: path,
    successPath: path,
    usernameSelector: selector,
    passwordSelector: selector,
    submitSelector: selector,
    successSelector: selector,
    usernameField: formField,
    passwordField: formField,
    cookieName: formField,
    /** Reuse only in memory in this exact artifact invocation. */
    reuse: z.enum(['case', 'suite']),
  })
  .strict()
  .refine(
    value =>
      value.loginPath !== value.successPath &&
      value.submitPath !== value.successPath &&
      value.usernameField !== value.passwordField &&
      new Set([value.usernameSelector, value.passwordSelector, value.submitSelector]).size === 3,
    'Distinct reviewed form inputs and success path required.',
  )

export const nativeSessionResourceSchema = z.object({ name, identity: identity.optional() }).strict()
export const nativeSessionResourceListSchema = z.array(nativeSessionResourceSchema).min(1).max(4)
export type NativeSessionResource = z.infer<typeof nativeSessionResourceSchema>
export type NativeSessionIdentity = z.infer<typeof identity>

export const nativeSessionOperation = {
  open: 'browser.session.open',
  switch: 'browser.session.switch',
  authenticate: 'browser.session.authenticate',
  close: 'browser.session.close',
} as const
export const nativeSessionOperationIds = Object.freeze(Object.values(nativeSessionOperation))
export function isNativeSessionOperation(id: string): id is (typeof nativeSessionOperationIds)[number] {
  return nativeSessionOperationIds.some(operation => id === operation)
}
export const nativeSessionInputSchema = z.object({ session: name }).strict()

/** Only ordinary exact-origin DOM/navigation actions in this first auth slice.
 * Capturing/logging, arbitrary scripts, nested/popups, network mocking, file
 * operations and mutating wire requests have separate evidence boundaries.
 */
export const qualifiedSessionStockActionIds = [
  'browser.navigation.navigate.to.environment.base.url',
  'browser.navigation.goto',
  'browser.navigation.reload',
  'browser.navigation.go.back',
  'browser.browser.state.go.forward',
  'browser.browser.assertion.assert.page.title',
  'browser.browser.assertion.assert.full.url',
  'browser.browser.assertion.assert.url.contains',
  'browser.navigation.assertion.assert.url.route.equals',
  'browser.assertions.visible',
  'browser.assertions.hidden',
  'browser.assertions.text',
  'browser.assertions.text-contains',
  'browser.text.assertion.assert.element.equals.text',
  'browser.element.state.assertion.assert.element.enabled',
  'browser.element.state.assertion.assert.element.attached',
  'browser.element.property.assertion.assert.element.count',
  'browser.wait.wait.for.element',
  'browser.synchronization.wait.for.element.state',
  'browser.synchronization.wait.for.element.text',
  'browser.synchronization.wait.for.url',
  'browser.mouse.click',
] as const

export type SessionCaseForPreparation = {
  caseId: string
  sessions?: NativeSessionResource[]
  steps: Array<{
    stepId: string
    operationId: string
    inputs: Record<string, unknown>
    locatorMode?: 'strict' | 'journey'
    reviewedExtension?: boolean
  }>
}
export function validateNativeSessionCases(cases: readonly SessionCaseForPreparation[]) {
  const usesSessions = cases.some(c => c.sessions || c.steps.some(s => isNativeSessionOperation(s.operationId)))
  if (!usesSessions) return false
  if (cases.length > 16 || cases.some(c => !c.sessions))
    throw Error('A native session suite must use explicit resources in every case (maximum 16).')
  const identityDefinitions = new Map<string, string>()
  for (const c of cases) {
    const enriched = c as SessionCaseForPreparation & {
      flow?: unknown
      nativeFlow?: unknown
      visualGroups?: unknown[]
      apiClients?: unknown[]
    }
    if (
      enriched.flow != null ||
      enriched.nativeFlow != null ||
      enriched.visualGroups?.length ||
      enriched.apiClients?.length
    )
      throw Error(
        'Combining native session resources with advanced flows, visual groups or API clients is not yet qualified.',
      )
    const resources = nativeSessionResourceListSchema.parse(c.sessions)
    const byName = new Map(resources.map(r => [r.name, r]))
    if (byName.size !== resources.length) throw Error('Duplicate native session resource.')
    for (const { identity } of resources) {
      if (!identity) continue
      const value = JSON.stringify(identity)
      const previous = identityDefinitions.get(identity.ref)
      if (previous && previous !== value) throw Error('Conflicting reviewed native identity contracts.')
      identityDefinitions.set(identity.ref, value)
    }
    const opened = new Set<string>()
    const everOpened = new Set<string>()
    const authenticated = new Set<string>()
    let active: string | undefined
    if (c.steps[0]?.operationId !== nativeSessionOperation.open)
      throw Error('A session case must begin by opening its explicit resource.')
    for (const step of c.steps) {
      if (step.reviewedExtension || step.locatorMode)
        throw Error('Managed Journey, legacy locators and custom code are not admitted in native session resources.')
      if (isNativeSessionOperation(step.operationId)) {
        const { session } = nativeSessionInputSchema.parse(step.inputs)
        const resource = byName.get(session)
        if (!resource) throw Error('Unknown reviewed native session resource.')
        switch (step.operationId) {
          case nativeSessionOperation.open:
            if (everOpened.has(session)) throw Error('A native session resource is opened once per case.')
            everOpened.add(session)
            opened.add(session)
            active = session
            break
          case nativeSessionOperation.switch:
            if (!opened.has(session)) throw Error('Switch requires an open native session.')
            active = session
            break
          case nativeSessionOperation.authenticate:
            if (!resource.identity || active !== session || !opened.has(session) || authenticated.has(session))
              throw Error('Authenticate requires its active, open, not-yet-authenticated reviewed identity resource.')
            authenticated.add(session)
            break
          case nativeSessionOperation.close:
            if (!opened.delete(session)) throw Error('Close requires an open native session.')
            if (active === session) active = undefined
            break
        }
      } else {
        if (!active || !qualifiedSessionStockActionIds.some(id => id === step.operationId))
          throw Error('Action is outside the qualified native session resource scope: ' + step.stepId)
        if (byName.get(active)?.identity && !authenticated.has(active))
          throw Error('Authenticate the active identity resource before ordinary Actions.')
      }
    }
    if (everOpened.size !== resources.length) throw Error('Every declared native session resource must be used.')
    for (const r of resources) {
      if (r.identity && !authenticated.has(r.name))
        throw Error('A declared identity must have an explicit authenticate Action.')
    }
  }
  return true
}

/** Canonical, sorted reference list. No username/password or credential content. */
export function sessionIdentityRefs(cases: readonly SessionCaseForPreparation[]) {
  return [...new Set(cases.flatMap(c => (c.sessions ?? []).flatMap(r => (r.identity ? [r.identity.ref] : []))))].sort()
}
