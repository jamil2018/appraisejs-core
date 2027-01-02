import type { VerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'

import {
  isPassiveNativeJourneyOperation,
  isSingleClickPermissionJourney,
} from '@/lib/engine-native/journey-passive-operations'

/** Narrow qualification, not a production replacement for verified-navigation.
 * The existing native wire policy permits same-origin GET/HEAD resource loads.
 * Consequently only an approved passive inspection WITH resource loading
 * enabled is eligible, and only on the configured owned HTTP fixture. */
export function assertOwnedPassiveNativeJourneyPolicy(
  policy: VerifiedRun,
  fixtureOrigin: string,
  expectedCaseId: string,
  expectedActionIds: string[],
) {
  if (
    policy.kind !== 'inspect' ||
    policy.origin !== fixtureOrigin ||
    policy.caseId !== expectedCaseId ||
    policy.loadResources !== true ||
    policy.live ||
    policy.searchSetup ||
    policy.dataRule ||
    policy.detailRoute ||
    policy.bindings.permission === 'ask' ||
    policy.pressEnter ||
    policy.query ||
    policy.initialQuery ||
    !/^\/(?!\/)[a-z0-9_/-]*$/.test(policy.route) ||
    policy.operations.length !== expectedActionIds.length ||
    policy.operations[0] !== 'browser.navigation.goto' ||
    policy.operations.some(
      (operation, index) =>
        !isPassiveNativeJourneyOperation(operation) ||
        operation !== expectedActionIds[index] ||
        (index !== 0 && operation === 'browser.navigation.goto'),
    )
  )
    throw Error('This verified design needs native policy features not yet qualified.')
}

export function assertOwnedSingleClickNativePermissionPolicy(
  policy: VerifiedRun,
  fixtureOrigin: string,
  expectedCaseId: string,
  expectedActionIds: string[],
) {
  if (
    policy.kind !== 'activate' ||
    policy.origin !== fixtureOrigin ||
    policy.caseId !== expectedCaseId ||
    policy.loadResources !== true ||
    policy.live ||
    policy.searchSetup ||
    policy.dataRule ||
    policy.detailRoute ||
    policy.bindings.permission !== 'ask' ||
    policy.pressEnter ||
    policy.query ||
    policy.initialQuery ||
    !/^\/(?!\/)[a-z0-9_/-]*$/.test(policy.route) ||
    !isSingleClickPermissionJourney(policy.operations) ||
    policy.operations.length !== expectedActionIds.length ||
    policy.operations.some((id, i) => id !== expectedActionIds[i])
  )
    throw Error('This verified design needs a different native mutation policy.')
}
