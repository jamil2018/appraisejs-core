import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const limit = 2048
const maxReportBytes = 16 * 1024 * 1024
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const isHash = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value)

function exportedReportMatches(root, receiptId, report) {
  if (!/^[a-zA-Z0-9_-]{1,160}$/u.test(receiptId) || !lstatSync(root).isDirectory() || realpathSync(root) !== root)
    return false
  const fd = openSync(join(root, receiptId + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const record = fstatSync(fd)
    if (!record.isFile() || record.size !== report.size) return false
    const bytes = Buffer.alloc(record.size)
    let offset = 0
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!read) return false
      offset += read
    }
    return fstatSync(fd).size === report.size && hash(bytes) === report.contentHash
  } finally {
    closeSync(fd)
  }
}

export function inspectHistoricalReportEvidence(db, projectId, artifactExport) {
  let canonical
  try {
    // The runtime operation and app catalog canonical JSON implementations use the same ordered-key format.
    canonical = require('../../packages/cucumber-runtime/dist/canonical-json.js').canonicalOperationJson
  } catch {
    // Missing local parser is reported per retained Journey report.
  }
  const rows = db
    .prepare(
      `
    SELECT r.targetProjectId AS reportProject, t.targetProjectId AS runProject, t.id AS testRunId,
      t.runId, t.result, t.status, t.evidenceHealth, t.intent, t.environmentSnapshotHash AS runEnvironmentHash,
      k.targetProjectId AS capsuleProject, k.id AS capsuleId,
      k.capsuleHash, k.manifestHash, a.id AS attemptId, a.capsuleId AS attemptCapsuleId,
      b.runId AS bindingRun, b.preparedCapsuleId, b.executionCycleId, e.executionCycleId AS receiptCycleId,
      c.targetProjectId AS cycleProject, c.journeyId, c.cycleId, c.preparedCapsulesHash, c.environmentSnapshotHash,
      e.id AS receiptId, e.receiptHash, e.runtimeBytesHash,
      EXISTS(SELECT 1 FROM Report other WHERE other.testRunId=r.testRunId AND other.id<>r.id) AS ambiguousReport,
      CASE WHEN length(CAST(e.evidenceJson AS BLOB)) <= 1048576 THEN e.evidenceJson END AS evidenceJson
    FROM Report r LEFT JOIN TestRun t ON r.testRunId=t.id
    LEFT JOIN RuntimeCapsule k ON k.testRunId=t.id
    LEFT JOIN RuntimeCapsuleExecutionAttempt a ON a.testRunId=t.id
    LEFT JOIN QualityJourneyExecutionTestRun b ON b.testRunId=t.id
    LEFT JOIN QualityJourneyExecutionEvidenceReceipt e ON e.testRunId=t.id
    LEFT JOIN QualityJourneyExecutionCycle c ON c.id=b.executionCycleId
    LEFT JOIN QualityJourneyExecutionCycle ec ON ec.id=e.executionCycleId
    WHERE r.targetProjectId=? OR t.targetProjectId=? OR k.targetProjectId=? OR c.targetProjectId=?
      OR ec.targetProjectId=? LIMIT ?
  `,
    )
    .iterate(projectId, projectId, projectId, projectId, projectId, limit + 1)
  const counts = {
    ambiguousReport: 0,
    receiptMatched: 0,
    exportedBytesMatched: 0,
    independentOrLegacy: 0,
    missingOrForeign: 0,
    invalidSeal: 0,
    missingParser: 0,
    exportUnreadableOrChanged: 0,
    exportAbsent: 0,
    bounded: true,
  }
  let seen = 0
  let budget = maxReportBytes * 4
  for (const row of rows) {
    if (++seen > limit) {
      counts.bounded = false
      break
    }
    if (
      row.reportProject !== projectId ||
      row.runProject !== projectId ||
      (row.capsuleProject !== null && row.capsuleProject !== projectId)
    ) {
      counts.missingOrForeign++
      continue
    }
    if (!row.executionCycleId && !row.receiptId) {
      counts.independentOrLegacy++
      continue
    }
    if (row.ambiguousReport) {
      counts.ambiguousReport++
      continue
    }
    if (
      !row.capsuleId ||
      !row.attemptId ||
      row.attemptCapsuleId !== row.capsuleId ||
      !row.receiptId ||
      row.receiptCycleId !== row.executionCycleId ||
      row.cycleProject !== projectId ||
      row.bindingRun !== row.runId ||
      row.intent !== 'QUALITY_JOURNEY' ||
      row.runEnvironmentHash !== row.environmentSnapshotHash
    ) {
      counts.missingOrForeign++
      continue
    }
    if (!canonical) {
      counts.missingParser++
      continue
    }
    let report
    try {
      const e = JSON.parse(row.evidenceJson)
      const expected = {
        schemaVersion: 'appraise.quality-journey/v1',
        targetProjectId: projectId,
        journeyId: row.journeyId,
        cycleId: row.cycleId,
        executionCycleId: row.executionCycleId,
        preparedCapsuleId: row.preparedCapsuleId,
        preparedCapsulesHash: row.preparedCapsulesHash,
        environmentSnapshotHash: row.environmentSnapshotHash,
        testRunId: row.testRunId,
        runId: row.runId,
        runtimeCapsuleId: row.capsuleId,
        runtimeCapsuleHash: row.capsuleHash,
        manifestHash: row.manifestHash,
        attemptId: row.attemptId,
        status: row.status,
        result: row.result,
        evidenceHealth: row.evidenceHealth,
      }
      const reports = e.artifacts.filter(artifact => artifact.kind === 'report')
      report = reports[0]
      if (
        !Object.entries(expected).every(
          ([key, value]) =>
            typeof value === 'string' &&
            value.length > 0 &&
            e[key] === value &&
            (!key.endsWith('Hash') || isHash(value)),
        ) ||
        e.status !== 'COMPLETED' ||
        !['PASSED', 'FAILED'].includes(e.result) ||
        e.evidenceHealth !== 'valid' ||
        hash(canonical(e)) !== row.receiptHash ||
        hash(canonical(e.artifacts)) !== row.runtimeBytesHash ||
        !Array.isArray(e.missingArtifacts) ||
        e.missingArtifacts.includes('report') ||
        reports.length !== 1 ||
        !isHash(report.contentHash) ||
        !Number.isSafeInteger(report.size) ||
        report.size < 1 ||
        report.size > maxReportBytes
      )
        throw new Error('Unmatched retained report')
    } catch {
      counts.invalidSeal++
      continue
    }
    counts.receiptMatched++
    if (!artifactExport) {
      counts.exportAbsent++
      continue
    }
    if ((budget -= report.size) < 0) {
      counts.bounded = false
      break
    }
    try {
      if (exportedReportMatches(artifactExport, row.receiptId, report)) counts.exportedBytesMatched++
      else counts.exportUnreadableOrChanged++
    } catch {
      counts.exportUnreadableOrChanged++
    }
  }
  const status =
    !counts.bounded ||
    counts.ambiguousReport ||
    counts.missingOrForeign ||
    counts.invalidSeal ||
    counts.missingParser ||
    counts.exportUnreadableOrChanged
      ? 'unsupported'
      : counts.independentOrLegacy || counts.exportAbsent
        ? 'not_yet_inventoried'
        : 'verified'
  return { code: 'HISTORICAL_REPORT_RECEIPT_AND_EXPORTED_BYTES', status, counts }
}
