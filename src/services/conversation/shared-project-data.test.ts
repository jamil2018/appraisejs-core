import { expect, it } from 'vitest'

import { redactSecrets } from './shared-project-data'

it.each([
  ['Login failed for hunter2 at step 3', 'hunter2'],
  ['page.goto: https://sam:hunter9@shop.test/ refused', 'sam:hunter9'],
  ['Authorization: Bearer abcdef123456789', 'abcdef123456789'],
  ['{"password":"open sesame","user":"sam"}', 'open sesame'],
  ['set-cookie: sid=s3ss10n; Path=/', 's3ss10n'],
  ['api_key=live-998877', 'live-998877'],
  ['When the user fills "pa55word" in the Password field', 'pa55word'],
  ['token eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl was refused', 'eyJzdWIiOi'],
])('removes the secret from: %s', (text, secret) => {
  expect(redactSecrets(text, ['hunter2'])).not.toContain(secret)
})

it('keeps the error text that explains a failure', () => {
  const error =
    'OperationExecutionError: Target text did not contain "Forgot password?".\nExpected 3 items, found 2 at https://shop.test/cart?page=2'
  expect(redactSecrets(error)).toBe(error)
})
