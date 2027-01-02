import type { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey'
import { readReportedSteps } from './app-managed-triage-steps'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import type { TriageInput } from './quality-journey-triage-input'

const text = 'browser.text.assertion.assert.element.equals.text'
const digest = 'sha256:' + 'a'.repeat(64)
const rule = { source: 'public', variant: 'WORD_SPACE', articlesOnly: true, first: true, role: 'heading' }
const attached = {
  caseId: 'case',
  index: 1,
  rule,
  region: 'header',
  query: 'Apricot ',
  expected: 'Apricot pie',
  actual: 'Apricot pie',
  check: 'suggestion',
}

async function reported({
  comparison = undefined as typeof attached | undefined,
  status = 'passed',
  parameters = [
    { name: 'shouldEqual', value: true },
    { name: 'elementText', value: 'Shipping takes two days' },
  ],
  manifestHash = undefined as string | undefined,
  sourceScenarioRevisionId = 'scenario',
}) {
  const manifest = {
    sourceScenarioRevisionId,
    steps: [
      { stepId: 'click', operation: { id: 'browser.mouse.click' }, parameters: [] },
      { stepId: 'click', operation: { id: text }, parameters },
    ],
  }
  const note = {
    kind: 'verified-design/v1',
    verificationId: 'check',
    claimRevisionId: 'claim',
    observationId: 'seen',
    evidenceHash: digest,
    mappingHash: digest,
    ...(comparison && { publicDataHash: hashCanonical(['public-record/v1', null, rule]) }),
    operations: [['browser.mouse.click', text]],
  }
  const client = {
    qualityJourneyPreparedRuntimeCapsule: {
      findMany: async () => [
        { id: 'capsule', manifestJson: JSON.stringify(manifest), manifestHash: manifestHash ?? hash(manifest) },
      ],
    },
    qualityJourneyScenarioRevision: {
      findMany: async () => [
        {
          scenarioRevisionId: 'scenario',
          enrichmentJson: JSON.stringify({ feasibilityNotes: [JSON.stringify(note)] }),
        },
      ],
    },
  } as unknown as PrismaClient
  const input = {
    journeyId: 'journey',
    targetProjectId: 'project',
    scenarios: [
      {
        revisionId: 'scenario',
        intent: {
          steps: [{ stepId: 'click', action: 'Click “Shipping”', expected: '“Shipping takes two days” is visible.' }],
        },
      },
    ],
    runs: [
      {
        testRunId: 'run',
        ...(comparison && { testCaseId: 'case' }),
        scenarioRevisionId: 'scenario',
        preparedCapsuleId: 'capsule',
        evidenceReceiptId: 'receipt',
        evidence: {},
      },
    ],
  } as unknown as TriageInput
  const steps = ['Click “Shipping” [operation 1]', 'Click “Shipping” [operation 2]'].map(name => ({
    name,
    keyword: 'Then',
    result: { status },
    ...(comparison && {
      embeddings: [
        {
          mime_type: 'application/vnd.appraisejs.public-comparison.v1+json',
          data: Buffer.from(JSON.stringify(comparison)).toString('base64'),
        },
      ],
    }),
  }))
  const report = JSON.stringify([
    { tags: [], elements: [{ name: 'Shipping', tags: comparison ? [{ name: '@tc_case' }] : [], steps }] },
  ])
  const [run] = await readReportedSteps(
    input,
    [{ receiptId: 'receipt', artifactKind: 'report', contentHash: digest, size: report.length, text: report }],
    client,
  )
  return run.steps
}

it('binds a live comparison to the successful step, case, sealed manifest and approved selection rule', async () => {
  const steps = await reported({ comparison: attached })
  expect(steps[1]).toMatchObject({ runtimeComparison: { ...attached, queryLength: 8 } })
  expect(steps[0]).not.toHaveProperty('runtimeComparison')
  for (const options of [
    { status: 'skipped' },
    { manifestHash: digest },
    { comparison: { ...attached, caseId: 'other' } },
    { comparison: { ...attached, rule: { ...rule, first: false } } },
    { comparison: { ...attached, actual: 'Other' } },
  ]) {
    expect((await reported({ comparison: attached, ...options }))[1]).not.toHaveProperty('runtimeComparison')
  }
})

it('tells the reviewer which approved text a passing assertion compared, and nothing else about the step', async () => {
  expect(await reported({})).toEqual([
    { reportStepIndex: 0, name: 'Click “Shipping” [operation 1]', status: 'passed' },
    {
      reportStepIndex: 1,
      name: 'Click “Shipping” [operation 2]',
      status: 'passed',
      comparedWith: 'Shipping takes two days',
      absentBeforeAction: true,
    },
  ])
})

it('leaves out values that are negated, not in the approved step, or not from the prepared test', async () => {
  for (const change of [
    {
      parameters: [
        { name: 'shouldEqual', value: false },
        { name: 'elementText', value: 'Shipping takes two days' },
      ],
    },
    { parameters: [{ name: 'elementText', value: 'A record selected at run time' }] },
    { manifestHash: digest },
    { sourceScenarioRevisionId: 'another-scenario' },
  ])
    expect((await reported(change))[1]).not.toHaveProperty('comparedWith')
})
