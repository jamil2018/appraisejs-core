import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { carriedDecisionHash, directDecisionHash } from '@/lib/quality-journey/scenario-approval'
import {
  scenarioBehavioralIntentHash,
  scenarioLayoutHash,
  scenarioEnrichmentHash,
} from '@/lib/quality-journey/scenario-contracts'
import { verifiedApprovalChain } from './prepared-scenario-approval'

it('authenticates carried decisions back to the reviewed human packet and refuses damage in either revision', async () => {
  const scope = { journeyId: 'j', targetProjectId: 'p' }
  const intent = {
    title: 'Checkout',
    narrative: 'A guest can finish checkout.',
    exploratoryRationale: 'Inspect the confirmation.',
    expectedSignals: ['Order number appears'],
    steps: [{ stepId: 'open', action: 'Open checkout', expected: 'The confirmation appears' }],
  }
  const enrichment = { observationIds: ['observation'], resourceAssumptionIds: [], feasibilityNotes: [] },
    layout = { x: 0, y: 0, sequence: 0 }
  const create = (id: string, previous: string | null) => {
    const portfolioRevision = {
      ...scope,
      id,
      predecessorPortfolioRevisionId: previous,
      discoveryCompletionHash: hashCanonical('discovery'),
      graphJson: '[]',
      coverageRationale: 'Checkout',
    }
    const scenarioRevision = {
      scenarioRevisionId: id + '-r',
      stableScenarioId: 'checkout',
      portfolioRevisionId: id,
      behavioralIntentJson: JSON.stringify(intent),
      behavioralIntentHash: scenarioBehavioralIntentHash(intent),
      enrichmentJson: JSON.stringify(enrichment),
      enrichmentHash: scenarioEnrichmentHash(enrichment),
      layoutJson: JSON.stringify(layout),
      layoutHash: scenarioLayoutHash(layout),
      contentHash: hashCanonical({
        stableScenarioId: 'checkout',
        scenarioRevisionId: id + '-r',
        behavioralIntent: intent,
        enrichment,
        layout,
      }),
    }
    const digest = previous
      ? carriedDecisionHash(previous, scenarioRevision, portfolioRevision)
      : directDecisionHash(scenarioRevision.scenarioRevisionId, 'APPROVED', null)
    return {
      ...scope,
      id,
      portfolioRevision,
      scenarioRevision,
      scenarioRevisionId: scenarioRevision.scenarioRevisionId,
      decision: 'APPROVED',
      actor: previous ? 'SYSTEM' : 'USER',
      carriedFromDecisionId: previous,
      idempotencyKey: previous ? 'carry-forward:' + previous : id,
      contentHash: digest,
      requestHash: digest,
      feedback: null as string | null,
    }
  }
  const a = create('a', null),
    b = create('b', 'a'),
    c = create('c', 'b')
  const rows = [a, b, c]
  const tx = {
    qualityJourneyScenarioDecision: {
      findFirst: ({ where }: { where: { id: string; portfolioRevision: typeof scope } }) =>
        rows.find(
          row =>
            row.id === where.id &&
            row.targetProjectId === where.portfolioRevision.targetProjectId &&
            row.journeyId === where.portfolioRevision.journeyId,
        ),
    },
  } as unknown as Prisma.TransactionClient
  expect(await verifiedApprovalChain(tx, scope, a.id)).toBe(true)
  expect(await verifiedApprovalChain(tx, scope, c.id)).toBe(true)
  const originalKey = a.idempotencyKey
  try {
    vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
    expect(await verifiedApprovalChain(tx, scope, c.id)).toBe(true)
    a.idempotencyKey = 'chat-scenarios:autonomy:prior:r1'
    expect(await verifiedApprovalChain(tx, scope, a.id)).toBe(false)
    expect(await verifiedApprovalChain(tx, scope, c.id)).toBe(false)
  } finally {
    a.idempotencyKey = originalKey
    vi.unstubAllEnvs()
  }
  for (const damage of [
    () => {
      a.scenarioRevision.behavioralIntentJson = JSON.stringify({ ...intent, title: 'changed on disk' })
    },
    () => {
      a.feedback = 'new feedback'
    },
    () => {
      a.actor = 'SYSTEM'
    },
    () => {
      b.actor = 'USER'
    },
    () => {
      b.portfolioRevision.predecessorPortfolioRevisionId = 'different'
    },
    () => {
      c.scenarioRevision.layoutJson = '{}'
    },
    () => {
      c.portfolioRevision.graphJson = '[1]'
    },
    () => {
      c.carriedFromDecisionId = c.id
    },
  ]) {
    const backup = structuredClone(rows)
    damage()
    expect(await verifiedApprovalChain(tx, scope, c.id)).toBe(false)
    rows.forEach((row, i) => Object.assign(row, backup[i]))
  }
})
