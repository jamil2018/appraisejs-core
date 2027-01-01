import { expect, it } from 'vitest'
import { nativeCiExecutionChoice } from './ci-eligibility'
import { makeIndependentNativeTargetReview, independentNativeTargetScope } from './independent-target'
it('uses exact standard target review; refuses missing or tampered proof and credentials', () => {
  const review = makeIndependentNativeTargetReview({
    version: 1,
    projectId: 'p',
    environmentId: 'e',
    scopeVersion: 1,
    baseUrl: 'https://owned.invalid/',
    engine: 'playwright',
    artifactHash: 'sha256:' + 'a'.repeat(64),
    allowDataChanges: true,
  })
  const receipt = {
    policyScope: independentNativeTargetScope,
    targetReviewJson: review.json,
    targetReviewHash: review.hash,
  }
  expect(nativeCiExecutionChoice(receipt)).toEqual({ allowDataChanges: true })
  expect(nativeCiExecutionChoice({ ...receipt, targetReviewHash: 'sha256:' + 'b'.repeat(64) })).toBeNull()
  expect(nativeCiExecutionChoice({ ...receipt, targetReviewJson: null })).toBeNull()
  expect(nativeCiExecutionChoice({ ...receipt, credentialMode: 'brokered-http-loopback-v1' })).toBeNull()
  expect(nativeCiExecutionChoice({ ...receipt, policyScope: 'http-loopback-per-request-v1' })).toBeNull()
})
