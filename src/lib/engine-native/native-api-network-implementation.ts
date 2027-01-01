import { nativeApiNetworkActions } from './native-api-network-contracts'
import { nativeApiNetworkRuntime } from './native-api-network-runtime'
import { playwrightApiNetworkFunctions, playwrightApiNetworkSource } from './playwright-api-network'
import { seleniumApiNetworkOperations, seleniumApiNetworkSource } from './selenium-api-network'
import playwrightPackageLock from './playwright-package-lock.json'
import seleniumPackageLock from './selenium-lock.json'

/** Canonical material for a source-owned native Action definition hash. The
 * exact common helper/adapter bodies, direct action body/name, and dependency
 * pins are supplied, not just the operation ID or human summary. A changed
 * shared helper deliberately invalidates every dependent native binding. */
export function nativeApiNetworkImplementationMaterial(id: string) {
  const action = nativeApiNetworkActions.find(a => a.id === id)
  const selenium = seleniumApiNetworkOperations.find(a => a[0] === id)
  const playwright = playwrightApiNetworkFunctions[id]
  if (!action || !selenium || !playwright) throw Error('No exact dual-engine native API/network implementation exists.')
  return {
    id,
    version: '1',
    scope: 'anonymous-independent-reviewed-target-v1',
    commonSource: nativeApiNetworkRuntime,
    playwright: {
      functionName: playwright.name,
      body: playwright.body,
      helperSource: playwrightApiNetworkSource,
      lock: playwrightPackageLock,
      mutates: !!playwright.mutates,
    },
    selenium: {
      functionName: selenium[2],
      source: seleniumApiNetworkSource,
      lock: seleniumPackageLock,
      mutates: selenium[3],
    },
  }
}
