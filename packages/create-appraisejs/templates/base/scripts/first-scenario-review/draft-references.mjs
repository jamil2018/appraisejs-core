import { invocationCensus } from './invocation-evidence.mjs'

const rowLimit = 2048
const maxDraftBytes = 1_048_576
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const stepReference = ref =>
  identifier(ref?.id) &&
  identifier(ref?.version) &&
  typeof ref.definitionHash === 'string' &&
  /^sha256:[a-f0-9]{64}$/u.test(ref.definitionHash)

export function inspectDraftReferences(db, projectId) {
  const invocations = invocationCensus(db, projectId)
  const drafts = db
    .prepare(
      `
    SELECT CASE WHEN length(CAST(contentJson AS BLOB)) <= 1048576 THEN contentJson END AS content
    FROM AuthoringScenarioDraft WHERE targetProjectId = ? LIMIT ?
  `,
    )
    .iterate(projectId, rowLimit + 1)
  const tag = db.prepare('SELECT targetProjectId, archivedAt FROM Tag WHERE id = ?')
  const locator = db.prepare(`
    SELECT l.targetProjectId, l.archivedAt, g.targetProjectId AS groupProject, g.archivedAt AS groupArchived
    FROM Locator l LEFT JOIN LocatorGroup g ON g.id = l.locatorGroupId WHERE l.id = ?
  `)
  const definition = db.prepare('SELECT 1 FROM StepDefinition WHERE id = ? AND version = ?')
  const counts = {
    drafts: 0,
    tags: 0,
    locators: 0,
    invocationIdentities: 0,
    unresolved: 0,
    malformed: 0,
    unclassifiedInvocations: 0,
    bounded: true,
  }
  let bytes = 0
  let seen = 0
  for (const row of drafts) {
    if (++seen > rowLimit || row.content === null || (bytes += Buffer.byteLength(row.content)) > maxDraftBytes) {
      counts.bounded = false
      break
    }
    try {
      const draft = JSON.parse(row.content)
      if (
        !draft ||
        typeof draft.title !== 'string' ||
        !Array.isArray(draft.tagIds) ||
        draft.tagIds.length > 64 ||
        !Array.isArray(draft.steps) ||
        draft.steps.length > 128
      )
        throw new Error('Invalid draft references')
      counts.drafts++
      for (const id of draft.tagIds) {
        if (!identifier(id)) throw new Error('Invalid tag reference')
        const record = tag.get(id)
        if (record?.targetProjectId !== projectId || record.archivedAt !== null) counts.unresolved++
        else counts.tags++
      }
      for (const step of draft.steps) {
        if (!Array.isArray(step?.parameters) || step.parameters.length > 128)
          throw new Error('Invalid draft parameters')
        for (const parameter of step.parameters) {
          if (!parameter || !['NUMBER', 'STRING', 'DATE', 'BOOLEAN', 'LOCATOR'].includes(parameter.type)) {
            throw new Error('Unknown draft parameter type')
          }
          if (parameter.type !== 'LOCATOR') continue
          if (!identifier(parameter.value)) throw new Error('Invalid locator reference')
          const record = locator.get(parameter.value)
          if (
            record?.targetProjectId !== projectId ||
            record.groupProject !== projectId ||
            record.archivedAt !== null ||
            record.groupArchived !== null
          )
            counts.unresolved++
          else counts.locators++
        }
        const ref = step.invocation?.step
        if (!stepReference(ref)) throw new Error('Invalid step reference')
        if (!definition.get(ref.id, ref.version)) counts.unresolved++
        else counts.invocationIdentities++
        invocations.inspect(step.invocation)
        counts.unclassifiedInvocations++
      }
    } catch {
      counts.malformed++
    }
  }
  const status =
    !counts.bounded || counts.malformed || counts.unresolved || invocations.status() === 'unsupported'
      ? 'unsupported'
      : counts.unclassifiedInvocations
        ? 'not_yet_inventoried'
        : 'verified'
  return { status, code: 'DRAFT_DECLARED_REFERENCE_IDENTITIES', counts, invocations: invocations.counts }
}

export function inspectAuthoredStepReferences(db, projectId) {
  const invocations = invocationCensus(db, projectId)
  const definition = db.prepare('SELECT 1 FROM StepDefinition WHERE id = ? AND version = ?')
  const counts = { matchedIdentities: 0, legacyWithoutInvocation: 0, malformed: 0, unresolved: 0, bounded: true }
  let bytes = 0
  for (const [step, parent, key] of [
    ['TestCaseStep', 'TestCase', 'testCaseId'],
    ['TemplateTestCaseStep', 'TemplateTestCase', 'templateTestCaseId'],
  ]) {
    const rows = db
      .prepare(
        `
      SELECT s.invocationJson IS NULL AS legacy,
        CASE WHEN length(CAST(s.invocationJson AS BLOB)) <= 65536 THEN s.invocationJson END AS invocation
      FROM "${step}" s JOIN "${parent}" p ON p.id = s."${key}" WHERE p.targetProjectId = ? LIMIT ?
    `,
      )
      .iterate(projectId, rowLimit + 1)
    let seen = 0
    for (const row of rows) {
      if (++seen > rowLimit) {
        counts.bounded = false
        break
      }
      if (row.legacy) {
        counts.legacyWithoutInvocation++
        continue
      }
      if (!row.invocation || (bytes += Buffer.byteLength(row.invocation)) > maxDraftBytes) {
        counts.bounded = false
        break
      }
      try {
        const invocation = JSON.parse(row.invocation)
        const ref = invocation?.step
        if (!stepReference(ref)) throw new Error('Invalid historical step reference')
        if (definition.get(ref.id, ref.version)) counts.matchedIdentities++
        else counts.unresolved++
        invocations.inspect(invocation)
      } catch {
        counts.malformed++
      }
    }
  }
  const status =
    !counts.bounded || counts.malformed || counts.unresolved || invocations.status() === 'unsupported'
      ? 'unsupported'
      : counts.matchedIdentities || counts.legacyWithoutInvocation
        ? 'not_yet_inventoried'
        : 'verified'
  return { status, code: 'AUTHORED_STEP_REFERENCE_IDENTITIES', counts, invocations: invocations.counts }
}
