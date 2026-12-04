import { expect, it, vi } from 'vitest'
import { createCheckoutClickProbe } from './checkout-click-v1.test-fixture'

const scope = { origin: 'http://127.0.0.1:4400', intentId: 'approved-intent', target: 'approved-button' }
const receipt = { intentId: scope.intentId, target: scope.target, orderId: 'order-4' }

it('consumes one dispatch slot before calling the driver and reconciles effects only through GET', async () => {
  const probe = createCheckoutClickProbe(scope)
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(receipt))
  let repeatedDispatch: string | undefined
  let observationDuringDispatch: string | undefined
  const driver = vi.fn(async () => {
    repeatedDispatch = await probe
      .dispatchOnce(async () => {})
      .then(
        () => 'dispatched',
        (error: Error) => error.message,
      )
    observationDuringDispatch = await probe.reconcile(transport)
    throw Error('Indeterminate driver result')
  })
  expect(await probe.reconcile(transport)).toBe('UNKNOWN')
  await probe.dispatchOnce(driver)
  expect(repeatedDispatch).toContain('already consumed')
  expect(observationDuringDispatch).toBe('UNKNOWN')
  await expect(probe.dispatchOnce(driver)).rejects.toThrow('already consumed')
  expect(driver).toHaveBeenCalledTimes(1)
  expect(await probe.reconcile(transport)).toBe('VERIFIED')
  expect(await probe.reconcile(transport)).toBe('VERIFIED')
  expect(transport).toHaveBeenCalledTimes(2)
  for (const call of transport.mock.calls) {
    expect(call[0]).toBe('http://127.0.0.1:4400/receipt-status/approved-intent')
    expect(call[1]).toMatchObject({ method: 'GET', redirect: 'error' })
  }
})

it.each([
  Response.json({ ...receipt, intentId: 'another-intent' }),
  Response.json({ ...receipt, target: 'replacement-button' }),
  Response.json({ ...receipt, orderId: '' }),
  new Response('not JSON'),
  new Response('Unavailable', { status: 404 }),
  Response.redirect(scope.origin + '/elsewhere'),
])('keeps a missing or mismatched receipt unknown after the driver returns', async response => {
  const probe = createCheckoutClickProbe(scope)
  await probe.dispatchOnce(async () => {})
  expect(await probe.reconcile(async () => response)).toBe('UNKNOWN')
  await expect(probe.dispatchOnce(async () => {})).rejects.toThrow('already consumed')
})

it('refuses non-loopback or ambiguous receipt addresses', () => {
  expect(() => createCheckoutClickProbe({ ...scope, origin: 'https://example.invalid' })).toThrow()
  expect(() => createCheckoutClickProbe({ ...scope, origin: scope.origin + '/extra' })).toThrow()
  expect(() => createCheckoutClickProbe({ ...scope, intentId: '../unreviewed' })).toThrow()
})
