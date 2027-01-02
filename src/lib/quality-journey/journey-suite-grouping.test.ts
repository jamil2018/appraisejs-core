import { expect, it } from 'vitest'
import { reviewedPlacements } from './journey-suite-grouping'
import {
  automationTargetBindingSchema,
  exactGroupedSuiteMembership,
  targetSemanticHash,
  hashAutomationMaterialization,
} from './automation-contracts'

const resolution = {
  destinationModuleId: 'billing',
  reusable: ['billing', 'orders'].map(id => ({
    resourceKind: 'MODULE',
    resourceId: 'module:' + id,
    requirementId: 'pay',
  })),
}
const row = (id: string, refs: string[] = []) => ({
  scenarioRevisionId: id,
  behavioralIntentJson: JSON.stringify({
    title: id,
    requirementIds: ['pay'],
    steps: [{ action: 'Open /checkout as a visitor' }],
  }),
  enrichmentJson: JSON.stringify({ resourceAssumptionIds: refs }),
})

it('distinguishes live result groups from submitted checks while preserving older placements', () => {
  const rows = ['word', 'phrase'].map(id => {
    const item = row(id)
    const intent = JSON.parse(item.behavioralIntentJson)
    intent.steps.push({ action: 'Observe the live search results' })
    return { ...item, behavioralIntentJson: JSON.stringify(intent) }
  })
  expect(reviewedPlacements(rows, resolution, true)).toMatchObject([
    {
      name: 'Live search · Checks on /checkout',
      scenarioRevisionIds: ['phrase', 'word'],
      caseTitles: ['Live results · phrase', 'Live results · word'],
    },
  ])
  expect(reviewedPlacements(rows, resolution)?.[0].name).toBe('Checks on /checkout')
  const mixed = [rows[0], row('submitted')]
  expect(reviewedPlacements(mixed, resolution, true)).toEqual(reviewedPlacements(mixed, resolution))
})

it('partitions only the reviewed members by compatible module before grouping pages', () => {
  const rows = [row('card'), row('bank'), row('invoice', ['module:orders'])]
  expect(reviewedPlacements(rows, resolution)).toEqual([
    { moduleId: 'billing', name: 'Checks on /checkout', scenarioRevisionIds: ['bank', 'card'] },
    { moduleId: 'orders', name: 'invoice', scenarioRevisionIds: ['invoice'] },
  ])
  for (const refs of [['module:foreign'], ['module:orders', 'module:billing']])
    expect(reviewedPlacements([row('card', refs)], resolution)).toBeNull()
})

it('only proposes sharing an equivalent authored check, independent of revision and step IDs', () => {
  const revision = (id: string, action = 'Pay') => ({
    ...row(id),
    behavioralIntentJson: JSON.stringify({
      title: 'Checkout',
      requirementIds: ['pay'],
      steps: [{ stepId: id, action }],
    }),
  })
  const first = revision('first')
  const second = revision('second')
  expect(reviewedPlacements([first, second], resolution)).toEqual([
    { moduleId: 'billing', name: 'Checkout', scenarioRevisionIds: ['first', 'second'], sharedTarget: true },
  ])
  for (const changed of [
    revision('second', 'Cancel'),
    { ...second, enrichmentJson: JSON.stringify({ resourceAssumptionIds: ['locator:card'] }) },
  ]) {
    expect(reviewedPlacements([first, changed], resolution)).toEqual([
      { moduleId: 'billing', name: 'Checkout · related checks', scenarioRevisionIds: ['first', 'second'] },
    ])
  }
})

it('preserves the historical singleton hash and refuses ambiguous or changed grouped membership', () => {
  const legacy = automationTargetBindingSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    targetProjectId: 'project',
    moduleId: 'billing',
    suite: { id: 'suite', name: 'Payment', description: null },
    testCase: {
      id: 'card',
      title: 'Card',
      description: 'pay',
      steps: [{ order: 0, label: 'Pay', icon: 'VALIDATION', gherkinStep: 'Given a card', invocationJson: '{}' }],
    },
  })
  expect(targetSemanticHash(legacy)).toEqual(
    hashAutomationMaterialization({
      schemaVersion: legacy.schemaVersion,
      targetProjectId: 'project',
      moduleId: 'billing',
      suite: { name: 'Payment', description: null },
      testCase: { title: 'Card', description: 'pay', steps: legacy.testCase.steps },
    }),
  )
  expect(exactGroupedSuiteMembership(legacy, ['card'])).toBe(true)
  expect(exactGroupedSuiteMembership(legacy, ['card', 'bank'])).toBe(false)
  const group = (caseIds: string[]) =>
    automationTargetBindingSchema.parse({
      ...legacy,
      suite: { ...legacy.suite, membership: { version: 'REVIEWED_REQUIREMENT_GROUP_V1', caseIds } },
    })
  for (const ids of [['bank', 'bank'], ['card', 'bank'], ['bank', 'other'], ['card']])
    expect(() => group(ids)).toThrow()
  const packet = group(['bank', 'card'])
  expect(targetSemanticHash(packet)).not.toBe(targetSemanticHash(legacy))
  expect(exactGroupedSuiteMembership(packet, ['card', 'bank'])).toBe(true)
  for (const ids of [['card'], ['card', 'foreign'], ['card', 'card'], ['bank', 'card', 'foreign']])
    expect(exactGroupedSuiteMembership(packet, ids)).toBe(false)
})
