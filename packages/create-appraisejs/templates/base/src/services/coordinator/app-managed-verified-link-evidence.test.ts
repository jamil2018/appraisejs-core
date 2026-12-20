import { describe, expect, it } from 'vitest'
import type { TriageInput } from './quality-journey-triage-input'
import type { readAppManagedTriageEvidence } from './app-managed-triage-evidence'
import { verifiedLinkFact } from './app-managed-verified-link-evidence'

const digest = 'sha256:' + 'a'.repeat(64)
const caseId = 'case-1'
const revision = 'scenario-1'
const payload = {
  version: 1,
  caseId,
  scenarioRevisionId: revision,
  stepIndex: 4,
  role: 'link',
  region: 'main',
  approvedTextMatched: true,
  activated: false,
}
type Fixture = Array<{
  id: string
  name: string
  tags: Array<{ name: string; line: number }>
  elements: Array<{
    id: string
    name: string
    keyword: string
    type: string
    tags: Array<{ name: string; line: number }>
    steps: Array<{
      keyword: string
      name: string
      result: { status: string }
      embeddings?: Array<{ mime_type: string; data: string }>
    }>
  }>
}>
const report = (value: unknown = payload): Fixture => [
  {
    id: 'feature',
    name: 'Root inspection',
    tags: [],
    elements: [
      {
        id: 'feature;root-inspection',
        name: 'The approved link appears',
        keyword: 'Scenario',
        type: 'scenario',
        tags: [{ name: '@tc_' + caseId, line: 1 }],
        steps: [
          { keyword: 'Given ', name: 'Open the environment', result: { status: 'passed' } },
          { keyword: 'And ', name: 'Verify the root route', result: { status: 'passed' } },
          { keyword: 'When ', name: 'Inspect the page', result: { status: 'passed' } },
          { keyword: 'Then ', name: 'Verify the link is visible', result: { status: 'passed' } },
          {
            keyword: 'And ',
            name: 'Verify the approved link text',
            result: { status: 'passed' },
            embeddings: [
              {
                mime_type: 'application/vnd.appraisejs.verified-link+json',
                data: Buffer.from(JSON.stringify(value)).toString('base64'),
              },
            ],
          },
          { keyword: 'After', name: '', result: { status: 'passed' } },
        ],
      },
    ],
  },
]
const input: TriageInput = {
  journeyId: 'journey',
  targetProjectId: 'project',
  executionCycleId: 'execution',
  cycleId: 'cycle',
  analysis: { artifactId: 'analysis', revisionId: 'analysis-1', contentHash: digest, content: { requirements: [] } },
  scenarios: [
    {
      artifactId: 'scenario',
      revisionId: revision,
      contentHash: digest,
      assertionSteps: [[1], [3, 4]],
      intent: { steps: [{ action: 'Open / as a visitor' }, { action: 'Find the “About” link in the main area' }] },
    },
  ],
  runs: [
    {
      testRunId: 'test-run',
      runId: 'run',
      scenarioRevisionId: revision,
      testCaseId: caseId,
      verifiedLinkCaseId: caseId,
      evidenceReceiptId: 'receipt',
      receiptHash: digest,
      evidence: {
        result: 'PASSED',
        status: 'COMPLETED',
        evidenceHealth: 'valid',
        missingArtifacts: [],
        artifacts: [{ kind: 'report', contentHash: digest, size: 1 }],
      },
    },
  ],
}
type Evidence = Awaited<ReturnType<typeof readAppManagedTriageEvidence>>
const evidence = (body: unknown): Evidence => [
  { receiptId: 'receipt', artifactKind: 'report', contentHash: digest, size: 1, text: JSON.stringify(body) },
]
const fact = (source: TriageInput = input, body: unknown = report(), artifacts: Evidence = evidence(body)) =>
  verifiedLinkFact(source, artifacts, source.runs[0]!)

describe('verified heading triage projection', () => {
  it('projects only the bounded semantic fact from a matched sealed final assertion', () => {
    expect(fact()).toEqual({
      reportStepIndex: 4,
      observation:
        'The actual visible named link inside the main area matched the approved expected text on the root page without activation.',
    })
    expect(fact({ ...input, runs: [{ ...input.runs[0]!, testCaseId: undefined }] })).toBeDefined()
  })

  it('rejects missing qualification, unhealthy evidence, and mismatched receipts', () => {
    expect(fact({ ...input, runs: [{ ...input.runs[0]!, verifiedLinkCaseId: undefined }] })).toBeUndefined()
    expect(
      fact({ ...input, runs: [{ ...input.runs[0]!, evidence: { ...input.runs[0]!.evidence, result: 'FAILED' } }] }),
    ).toBeUndefined()
    expect(fact(input, report(), [{ ...evidence(report())[0]!, receiptId: 'other' }])).toBeUndefined()
    expect(
      fact({ ...input, runs: [{ ...input.runs[0]!, evidence: { ...input.runs[0]!.evidence, artifacts: [] } }] }),
    ).toBeUndefined()
  })

  it('rejects wrong case, revision, marker position, and malformed or duplicate markers', () => {
    for (const changed of [
      { caseId: 'other' },
      { scenarioRevisionId: 'other' },
      { stepIndex: 3 },
      { region: 'header' },
      { approvedTextMatched: false },
      { extra: 'untrusted' },
    ])
      expect(fact(input, report({ ...payload, ...changed }))).toBeUndefined()
    const duplicate = report()
    duplicate[0]!.elements[0]!.steps[4]!.embeddings!.push({
      mime_type: 'application/vnd.appraisejs.verified-link+json',
      data: Buffer.from(JSON.stringify(payload)).toString('base64'),
    })
    expect(fact(input, duplicate)).toBeUndefined()
    const wrongTag = report()
    wrongTag[0]!.elements[0]!.tags = [{ name: '@tc_other', line: 1 }]
    expect(fact(input, wrongTag)).toBeUndefined()
    const malformed = report()
    malformed[0]!.elements[0]!.steps[4]!.embeddings![0]!.data = 'not base64!'
    expect(fact(input, malformed)).toBeUndefined()
  })

  it('rejects failing hooks, nonpassing steps, extra visible steps, and a missing final assertion pin', () => {
    const failedHook = report()
    failedHook[0]!.elements[0]!.steps[5]!.result.status = 'failed'
    expect(fact(input, failedHook)).toBeUndefined()
    const failedStep = report()
    failedStep[0]!.elements[0]!.steps[3]!.result.status = 'failed'
    expect(fact(input, failedStep)).toBeUndefined()
    const extraStep = report()
    extraStep[0]!.elements[0]!.steps.splice(4, 0, { keyword: 'And ', name: 'Extra', result: { status: 'passed' } })
    expect(fact(input, extraStep)).toBeUndefined()
    expect(fact({ ...input, scenarios: [{ ...input.scenarios[0]!, assertionSteps: [[1], [3]] }] })).toBeUndefined()
  })
})
