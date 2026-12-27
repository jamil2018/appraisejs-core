import { describe, expect, it } from 'vitest'

import { sortFailure, type EarlierRun } from './sort-failure'

const wrongText = 'OperationExecutionError: Target text did not contain "Welcome".'
const missingButton =
  'OperationExecutionError: Locator input "target" for operation "browser.mouse.click@1" must match exactly one element; found 0.'
const missingResult = missingButton.replace('browser.mouse.click@1', 'browser.assertions.visible@1')
const sort = (message: string | null, earlier: EarlierRun[] = [], extra = {}) =>
  sortFailure({ message, checkingStep: false, earlier, ...extra })

describe('sortFailure', () => {
  it('calls a wrong result a bug only when the unchanged test passed before', () => {
    expect(sort(wrongText, ['PASSED'])).toMatchObject({
      kind: 'BUG',
      happened: 'The text on the page did not include “Welcome”.',
    })
    expect(sort(wrongText).kind).toBe('UNCLEAR')
    expect(sort(wrongText, ['FAILED_SAME_STEP', 'FAILED_SAME_STEP']).kind).toBe('UNCLEAR')
  })

  it('calls a test flaky only after it fails, passes and fails again at the same step', () => {
    expect(sort(wrongText, ['PASSED', 'FAILED_SAME_STEP']).kind).toBe('FLAKY')
    expect(sort(wrongText, ['FAILED_SAME_STEP', 'PASSED', 'PASSED', 'FAILED_SAME_STEP']).kind).toBe('FLAKY')
    // It broke once and stayed broken.
    expect(sort(wrongText, ['FAILED_SAME_STEP', 'PASSED', 'PASSED']).kind).toBe('BUG')
    expect(sort(wrongText, ['PASSED', 'FAILED_OTHERWISE']).kind).toBe('BUG')
  })

  it('separates a control that moved from a checked result that disappeared', () => {
    expect(sort(missingButton, ['PASSED']).kind).toBe('CHANGED_PAGE')
    expect(sort(missingButton).kind).toBe('UNCLEAR')
    expect(sort(missingResult, ['PASSED'])).toMatchObject({
      kind: 'UNCLEAR',
      why: expect.stringContaining('Either the app stopped showing it, or the page was changed.'),
    })
    expect(sort(missingResult.replace('found 0', 'found 3'), ['PASSED']).kind).toBe('CHANGED_PAGE')
    const timeout = 'Error: locator.waitFor: Timeout 10000ms exceeded.\nCall log:\n  - waiting for locator("#total")'
    expect(sort(timeout, ['PASSED'], { checkingStep: true }).kind).toBe('UNCLEAR')
    expect(sort(timeout, ['PASSED']).kind).toBe('CHANGED_PAGE')
    // The element was there, so the page may not have changed.
    expect(sort(`${timeout}\n    - locator resolved to <button disabled>`, ['PASSED']).kind).toBe('UNCLEAR')
  })

  it.each([
    [
      'Failed to navigate to the http://127.0.0.1:4555/ url: page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4555/',
      'could not reach the site',
    ],
    ['Error: page.goto: NS_ERROR_UNKNOWN_HOST', 'could not reach the site'],
    ['Error: page.goto: net::ERR_CERT_DATE_INVALID at https://shop.test/', 'certificate'],
    ['OperationExecutionError: Configured environment credential is unavailable.', 'sign-in details'],
    ['Error: Test data unavailable. No eligible public record was found for the approved step.', 'no record'],
  ])('recognizes an environment problem whatever the history: %s', (message, happened) => {
    for (const earlier of [[], ['PASSED', 'FAILED_SAME_STEP']] satisfies EarlierRun[][])
      expect(sort(message, earlier)).toMatchObject({ kind: 'ENVIRONMENT', happened: expect.stringContaining(happened) })
  })

  it('does not mistake an error code printed by the page for an unreachable site', () => {
    const printed = "AssertionError: expected 'net::ERR_CONNECTION_REFUSED' to equal 'Saved'"
    expect(sort(printed, ['PASSED']).kind).toBe('BUG')
  })

  it('reports a refused permission without blaming the app', () => {
    const refused = 'Error: Permission refused. Appraise did not send the change, so this test stopped.'
    expect(sort(refused, ['PASSED']).kind).toBe('PERMISSION')
  })

  it('uses the Journey review when the recorded evidence cannot settle the cause', () => {
    expect(sort(wrongText, [], { reviewed: 'APP' }).kind).toBe('BUG')
    expect(sort(wrongText, [], { reviewed: 'ENVIRONMENT' }).kind).toBe('ENVIRONMENT')
    expect(sort(wrongText, ['PASSED'], { reviewed: 'TEST' }).kind).toBe('UNCLEAR')
    expect(sort(wrongText, ['PASSED', 'FAILED_SAME_STEP'], { reviewed: 'APP' }).kind).toBe('FLAKY')
  })

  it('names the approved text a verified run missed and the closest text on the page', () => {
    const missed = 'Error: The exact text "Total: $45" was not on the page.'
    const close = `${missed} The closest text was "Total: $40".`
    expect(sort(close)).toMatchObject({
      kind: 'UNCLEAR',
      happened: 'The test expects “Total: $45”, but the page did not show it. The closest text was “Total: $40”.',
      next: 'Open the page and compare it with what the failed step expects.',
    })
    expect(sort(close, ['PASSED']).kind).toBe('BUG')
    expect(sort(missed, ['PASSED'])).toMatchObject({
      kind: 'UNCLEAR',
      happened: 'The test expects “Total: $45”, but the page did not show it.',
    })
    expect(sort('Error: The expected text was not on the page.').happened).toBe(
      'The text this test expects was not on the page.',
    )
    expect(sort(wrongText, [], { screenshot: true }).next).toContain('screenshot')
  })

  it('quotes ordinary page text and withholds credential-like values', () => {
    expect(sort("AssertionError: expected 'Out of stock' to equal 'In stock'").happened).toBe(
      'The page showed “Out of stock” where the test expects “In stock”.',
    )
    expect(sort('Expected: 5 items\nObserved: 4 items').happened).toBe(
      'The page showed “4 items” where the test expects “5 items”.',
    )
    expect(sort("AssertionError: expected 'token: abc123' to equal 'In stock'").happened).not.toContain('abc123')
    expect(sort(null)).toMatchObject({ kind: 'UNCLEAR', happened: 'The step failed without recording a reason.' })
  })
})
