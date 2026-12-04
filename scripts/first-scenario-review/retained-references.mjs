// Offline census of selected stored identifiers. Payload display text and filesystem paths are never emitted.
const rowLimit = 2048
const maxJsonBytes = 131072
const tables = {
  TEST_CASE: 'TestCase',
  TEST_SUITE: 'TestSuite',
  TEST_RUN: 'TestRun',
  REPORT: 'Report',
  MODULE: 'Module',
  TAG: 'Tag',
  ENVIRONMENT: 'Environment',
  LOCATOR: 'Locator',
  LOCATOR_GROUP: 'LocatorGroup',
  QUALITY_JOURNEY: 'QualityJourney',
}
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value)
const identity = value => typeof value === 'string' && /^[\x20-\x7e]{1,200}$/u.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function json(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > maxJsonBytes)
    throw new Error('Unbounded retained payload')
  return JSON.parse(value)
}

export function inspectRetainedReferences(db, projectId) {
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const rows = sql => db.prepare(sql).all(projectId, projectId, rowLimit + 1)
  const owned = (table, id) => one(`SELECT targetProjectId FROM "${table}" WHERE id = ?`, id)
  const reportStep = db.prepare(`
    SELECT f.reportId FROM ReportStep s JOIN ReportScenario sc ON sc.id = s.reportScenarioId
    JOIN ReportFeature f ON f.id = sc.reportFeatureId WHERE s.id = ?
  `)
  const chat = { checked: 0, routes: 0, malformed: 0, unresolvedOrForeign: 0, unsupported: 0, bounded: true }
  const chatRows = rows(`
    SELECT m.contextJson AS context, m.recordsJson AS records FROM ProjectConversationMessage m
    JOIN ProjectConversation c ON c.id = m.conversationId WHERE c.targetProjectId = ?
      AND (m.contextJson IS NOT NULL OR m.recordsJson IS NOT NULL)
    UNION ALL
    SELECT NULL, r.recordsJson FROM ProjectConversationRead r
    JOIN ProjectConversation c ON c.id = r.conversationId AND c.targetProjectId = ?
    WHERE r.recordsJson IS NOT NULL LIMIT ?
  `)
  chat.bounded = chatRows.length <= rowLimit
  for (const row of chatRows.slice(0, rowLimit)) {
    let refs
    try {
      const records = row.records === null ? [] : json(row.records)
      if (!Array.isArray(records) || records.length > 128) throw new Error('Invalid retained records array')
      refs = row.context === null ? records : [json(row.context), ...records]
    } catch {
      chat.malformed++
      continue
    }
    for (const ref of refs) {
      if (!object(ref) || !identity(ref.id) || !identity(ref.kind)) {
        chat.malformed++
        continue
      }
      if (ref.destination === 'list' || ref.destination === 'create') {
        if (ref.reportStepId || ref.historicalRerun) chat.malformed++
        else chat.routes++
        continue
      }
      const table = Object.hasOwn(tables, ref.kind) ? tables[ref.kind] : null
      if (!table || ref.journeyDraftId !== undefined || ref.destination !== undefined) {
        chat.unsupported++
        continue
      }
      const historical = ref.historicalRerun
      if (
        (ref.reportStepId !== undefined && (ref.kind !== 'REPORT' || !identity(ref.reportStepId))) ||
        (historical !== undefined &&
          (ref.kind !== 'TEST_RUN' ||
            !object(historical) ||
            !digest(historical.reviewHash) ||
            (historical.reportId !== undefined && !identity(historical.reportId)) ||
            (historical.reportStepId !== undefined && (!identity(historical.reportStepId) || !historical.reportId))))
      ) {
        chat.malformed++
        continue
      }
      if (
        owned(table, ref.id)?.targetProjectId !== projectId ||
        (ref.reportStepId && reportStep.get(ref.reportStepId)?.reportId !== ref.id)
      ) {
        chat.unresolvedOrForeign++
        continue
      }
      if (
        ref.kind === 'REPORT' &&
        !one(
          `
        SELECT 1 FROM Report r JOIN TestRun tr ON tr.id=r.testRunId
        WHERE r.id=? AND tr.targetProjectId=r.targetProjectId
      `,
          ref.id,
        )
      ) {
        chat.unresolvedOrForeign++
        continue
      }
      if (
        historical?.reportId &&
        (!one(
          'SELECT 1 FROM Report WHERE id=? AND testRunId=? AND targetProjectId=?',
          historical.reportId,
          ref.id,
          projectId,
        ) ||
          (historical.reportStepId && reportStep.get(historical.reportStepId)?.reportId !== historical.reportId))
      ) {
        chat.unresolvedOrForeign++
        continue
      }
      chat.checked++
    }
  }

  const annotations = { checked: 0, malformed: 0, unresolvedOrForeign: 0, evidenceMismatch: 0, bounded: true }
  const annotationRows = rows(`
    SELECT a.reportStepId,a.evidenceKey,a.explanationJson,s.status AS stepStatus,r.id AS reportId,r.testRunId,
      r.targetProjectId AS reportProject,tr.targetProjectId AS runProject
    FROM ReportFailureExplanation a JOIN ReportStep s ON s.id=a.reportStepId
    JOIN ReportScenario sc ON sc.id=s.reportScenarioId JOIN ReportFeature f ON f.id=sc.reportFeatureId
    JOIN Report r ON r.id=f.reportId LEFT JOIN TestRun tr ON tr.id=r.testRunId
    WHERE r.targetProjectId=? OR tr.targetProjectId=? LIMIT ?
  `)
  annotations.bounded = annotationRows.length <= rowLimit
  for (const row of annotationRows.slice(0, rowLimit)) {
    let source
    try {
      source = json(row.explanationJson)?.sources
      if (
        !object(source) ||
        !digest(row.evidenceKey) ||
        !digest(source.reportHash) ||
        ![
          'reportId',
          'reportStepId',
          'testRunId',
          'attemptId',
          'evidenceReceiptId',
          'scenarioRevisionId',
          'approvedStepId',
          'approvalId',
        ].every(key => identity(source[key]))
      )
        throw new Error('Invalid retained annotation sources')
    } catch {
      annotations.malformed++
      continue
    }
    if (
      row.stepStatus !== 'FAILED' ||
      row.reportProject !== projectId ||
      row.runProject !== projectId ||
      row.reportId !== source.reportId ||
      row.reportStepId !== source.reportStepId ||
      row.testRunId !== source.testRunId ||
      !one('SELECT 1 FROM RuntimeCapsuleExecutionAttempt WHERE id=? AND testRunId=?', source.attemptId, row.testRunId)
    ) {
      annotations.unresolvedOrForeign++
      continue
    }
    const receipt = one(
      `SELECT e.evidenceJson,e.executionCycleId FROM QualityJourneyExecutionEvidenceReceipt e
      JOIN QualityJourneyExecutionCycle c ON c.id=e.executionCycleId
      WHERE e.id=? AND e.testRunId=? AND c.targetProjectId=?`,
      source.evidenceReceiptId,
      row.testRunId,
      projectId,
    )
    try {
      const evidence = json(receipt?.evidenceJson)
      const reports = Array.isArray(evidence.artifacts)
        ? evidence.artifacts.filter(item => item?.kind === 'report')
        : []
      if (
        evidence.targetProjectId !== projectId ||
        evidence.testRunId !== row.testRunId ||
        evidence.executionCycleId !== receipt.executionCycleId ||
        evidence.attemptId !== source.attemptId ||
        reports.length !== 1 ||
        reports[0].contentHash !== source.reportHash
      ) {
        throw new Error('Retained receipt does not match')
      }
    } catch {
      annotations.evidenceMismatch++
      continue
    }
    annotations.checked++
  }
  return [
    {
      code: 'TYPED_CHAT_REFERENCE_IDENTITIES',
      counts: chat,
      status:
        !chat.bounded || chat.malformed || chat.unresolvedOrForeign
          ? 'unsupported'
          : chat.unsupported
            ? 'not_yet_inventoried'
            : 'verified',
    },
    {
      code: 'RETAINED_ANNOTATION_IDENTITIES_AND_RECEIPT_METADATA',
      counts: annotations,
      status:
        !annotations.bounded || annotations.malformed || annotations.unresolvedOrForeign || annotations.evidenceMismatch
          ? 'unsupported'
          : 'verified',
    },
    { code: 'GLOBAL_PAYLOAD_ATTRIBUTION_AND_SEALED_ANNOTATION_PROOF_NOT_INVENTORIED', status: 'not_yet_inventoried' },
  ]
}
