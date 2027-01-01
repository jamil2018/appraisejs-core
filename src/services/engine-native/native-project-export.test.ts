import { describe, expect, it } from 'vitest'
import type { JourneyProjectExport } from '@prisma/client'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { isNativeProjectExportRecord, nativeProjectExportHistory } from './native-project-export'

const d = (char: string) => 'sha256:' + char.repeat(64)
const request = {
  schemaVersion: 'appraise.native-project-export/v1',
  id: '10f4a1f6-70b8-44ca-9b02-3767728b6179',
  time: '2027-01-01T00:00:00.000Z',
  selection: {
    targetProjectId: 'project',
    journeyId: 'journey',
    capsuleId: 'prepared',
    capsuleHash: d('a'),
    environmentId: 'environment',
    environmentHash: d('b'),
    target: 'playwright',
    artifactHash: d('c'),
  },
  approval: {
    decisionId: 'approval',
    decisionHash: d('d'),
    portfolioRevisionId: 'portfolio',
    revision: 1,
    cycleId: 'cycle',
    scenarioRevisionId: 'scenario',
    scenarioHash: d('e'),
  },
  path: 'appraise-tests/native-playwright-' + 'c'.repeat(64),
  artifactHash: d('c'),
  executableHash: d('f'),
  planHash: d('1'),
  rootHash: d('2'),
  rootIdentity: ['1', '2'],
  before: null,
  files: [{ path: 'tests/sample.spec.cjs', hash: d('3'), size: 19 }],
}
const row = (body: object, phase: 'REQUEST' | 'RESULT', id = request.id) =>
  ({
    id,
    requestId: request.id,
    journeyId: 'journey',
    targetProjectId: 'project',
    phase,
    evidenceJson: JSON.stringify(body),
    evidenceHash: hash(body),
  }) as JourneyProjectExport
const result = {
  schemaVersion: 'appraise.native-project-export-result/v1',
  requestHash: hash(request),
  time: '2027-01-01T00:00:02.000Z',
  result: 'Added',
  after: request.executableHash,
}
describe('retained native project package receipt history', () => {
  it('verifies a matching immutable package request and outcome, not only a claimed result', () => {
    const rows = [row(request, 'REQUEST'), row(result, 'RESULT', 'result')]
    expect(isNativeProjectExportRecord(rows[0])).toBe(true)
    expect(nativeProjectExportHistory(rows)).toEqual([{ proof: request, receipt: result }])
    expect(nativeProjectExportHistory(rows.slice(0, 1))).toEqual([{ proof: request, receipt: null }])
  })
  it('rejects changed outcome, foreign identity, or matching hashes over a foreign path', () => {
    expect(
      nativeProjectExportHistory([row(request, 'REQUEST'), row({ ...result, after: d('9') }, 'RESULT', 'result')])[0]
        ?.receipt,
    ).toBeNull()
    expect(
      nativeProjectExportHistory([
        row(request, 'REQUEST'),
        { ...row(result, 'RESULT', 'result'), targetProjectId: 'foreign' },
      ]),
    ).toEqual([null])
    expect(
      nativeProjectExportHistory([
        row({ ...request, path: 'appraise-tests/native-playwright-' + '9'.repeat(64) }, 'REQUEST'),
      ]),
    ).toEqual([null])
    expect(nativeProjectExportHistory([row({ other: 'legacy' }, 'REQUEST')])).toEqual([])
  })
})
