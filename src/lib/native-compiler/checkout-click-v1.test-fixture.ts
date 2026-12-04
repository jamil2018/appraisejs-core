// Fixture-only probe. The in-memory dispatch slot has no authority across a worker restart.
export function createCheckoutClickProbe(scope: { origin: string; intentId: string; target: string }) {
  const origin = new URL(scope.origin)
  const { intentId, target } = scope
  if (
    origin.origin !== scope.origin ||
    origin.protocol !== 'http:' ||
    origin.hostname !== '127.0.0.1' ||
    !origin.port ||
    !/^[a-z0-9-]+$/.test(intentId)
  ) {
    throw new Error('The probe requires a scoped disposable checkout.')
  }

  const receiptUrl = new URL('/receipt-status/' + intentId, origin)
  let state: 'unused' | 'in-flight' | 'attempted' = 'unused'

  return {
    async dispatchOnce(action: () => Promise<unknown>): Promise<void> {
      if (state !== 'unused') throw new Error('The dispatch slot is already consumed.')
      state = 'in-flight'
      try {
        await action()
      } catch {
        // A driver rejection cannot establish that zero effects occurred.
      } finally {
        state = 'attempted'
      }
    },
    async reconcile(transport: typeof fetch = fetch): Promise<'VERIFIED' | 'UNKNOWN'> {
      if (state !== 'attempted') return 'UNKNOWN'
      try {
        const response = await transport(receiptUrl.href, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        })
        if (!response.ok || response.redirected) return 'UNKNOWN'
        const receipt: unknown = await response.json()
        if (
          receipt &&
          typeof receipt === 'object' &&
          'intentId' in receipt &&
          receipt.intentId === intentId &&
          'target' in receipt &&
          receipt.target === target &&
          'orderId' in receipt &&
          typeof receipt.orderId === 'string' &&
          /^order-[1-9][0-9]*$/.test(receipt.orderId)
        ) {
          return 'VERIFIED'
        }
      } catch {
        // An unavailable or malformed receipt leaves the existing outcome unknown.
      }
      return 'UNKNOWN'
    },
  }
}
