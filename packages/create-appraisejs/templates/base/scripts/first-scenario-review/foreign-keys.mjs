const rootTables = ['Locator', 'LocatorGroup', 'Module', 'TestCase', 'TestSuite']

// Every physical FK into a guarded root needs an explicit ownership path.
// `onDelete` is part of the review because it may cause an implicit write.
const edges = [
  ['ConflictResolution', 'entityId', 'Locator', 'CASCADE'],
  ['LinkedJiraTicket', 'testCaseId', 'TestCase', 'RESTRICT'],
  ['Locator', 'locatorGroupId', 'LocatorGroup', 'CASCADE'],
  ['LocatorGroup', 'moduleId', 'Module', 'CASCADE'],
  ['Module', 'parentId', 'Module', 'CASCADE'],
  ['Review', 'testCaseId', 'TestCase', 'RESTRICT'],
  ['TemplateTestCaseStepParameter', 'defaultLocatorId', 'Locator', 'SET NULL'],
  ['TestCaseFlowBlock', 'testCaseId', 'TestCase', 'CASCADE'],
  ['TestCaseMetrics', 'testCaseId', 'TestCase', 'CASCADE'],
  ['TestCaseStep', 'testCaseId', 'TestCase', 'RESTRICT'],
  ['TestCaseStepParameter', 'locatorId', 'Locator', 'SET NULL'],
  ['TestRunTestCase', 'testCaseId', 'TestCase', 'CASCADE'],
  ['TestRunTestCase', 'testSuiteId', 'TestSuite', 'SET NULL'],
  ['TestSuite', 'moduleId', 'Module', 'CASCADE'],
  ['TestSuiteMetrics', 'testSuiteId', 'TestSuite', 'CASCADE'],
  ['_TagToTestCase', 'B', 'TestCase', 'CASCADE'],
  ['_TagToTestSuite', 'B', 'TestSuite', 'CASCADE'],
  ['_TestSuiteTestCases', 'A', 'TestCase', 'CASCADE'],
  ['_TestSuiteTestCases', 'B', 'TestSuite', 'CASCADE'],
]

const ownProject = { scope: 's.targetProjectId', joins: '' }
const parentOnly = { scope: 'r.targetProjectId', joins: '' }
const ownership = {
  ConflictResolution: parentOnly,
  LinkedJiraTicket: parentOnly,
  Locator: ownProject,
  LocatorGroup: ownProject,
  Module: ownProject,
  Review: parentOnly,
  TemplateTestCaseStepParameter: {
    scope: 'owner.targetProjectId',
    joins: `LEFT JOIN TemplateTestCaseStep step ON step.id = s.testCaseStepId
            LEFT JOIN TemplateTestCase owner ON owner.id = step.templateTestCaseId`,
  },
  TestCaseFlowBlock: parentOnly,
  TestCaseMetrics: ownProject,
  TestCaseStep: parentOnly,
  TestCaseStepParameter: {
    scope: 'owner.targetProjectId',
    joins: `LEFT JOIN TestCaseStep step ON step.id = s.testCaseStepId
            LEFT JOIN TestCase owner ON owner.id = step.testCaseId`,
  },
  TestRunTestCase: { scope: 'owner.targetProjectId', joins: 'LEFT JOIN TestRun owner ON owner.id = s.testRunId' },
  TestSuite: ownProject,
  TestSuiteMetrics: ownProject,
  _TagToTestCase: { scope: 'owner.targetProjectId', joins: 'LEFT JOIN Tag owner ON owner.id = s.A' },
  _TagToTestSuite: { scope: 'owner.targetProjectId', joins: 'LEFT JOIN Tag owner ON owner.id = s.A' },
  '_TestSuiteTestCases.A': { scope: 'owner.targetProjectId', joins: 'LEFT JOIN TestSuite owner ON owner.id = s.B' },
  '_TestSuiteTestCases.B': { scope: 'owner.targetProjectId', joins: 'LEFT JOIN TestCase owner ON owner.id = s.A' },
}

const key = fields => JSON.stringify(fields)
const quoted = name => '"' + name.replaceAll('"', '""') + '"'
const finding = (status, code, details) => ({ area: 'reader', status, code, ...details })
const edgeLimit = 2048
const rowLimit = 65536

export function inspectRootForeignKeyInventory(db, projectId) {
  const physical = db
    .prepare(
      `
    SELECT s.name AS source, f."from" AS column, f."table" AS target, f."to" AS parentColumn,
           f.on_delete AS onDelete, f.on_update AS onUpdate, f.seq AS sequence
      FROM sqlite_schema s, pragma_foreign_key_list(s.name) f
     WHERE s.type = 'table' AND f."table" COLLATE NOCASE IN (${rootTables.map(() => '?').join(',')})
     ORDER BY s.name, f.id, f.seq LIMIT ${edgeLimit + 1}
  `,
    )
    .all(...rootTables)
  if (physical.length > edgeLimit) return [finding('unsupported', 'ROOT_FOREIGN_KEY_INVENTORY_EXCEEDS_BOUND')]
  const signature = row =>
    key([row.source, row.column, row.target, row.onDelete, row.parentColumn, row.onUpdate, row.sequence])
  const observed = new Map(physical.map(row => [signature(row), row]))
  const expected = new Set(edges.map(edge => key([...edge, 'id', 'CASCADE', 0])))
  const unreviewed = physical.filter(row => !expected.has(signature(row)))
  const missing = edges.filter(edge => !observed.has(key([...edge, 'id', 'CASCADE', 0])))
  if (unreviewed.length || missing.length || observed.size !== physical.length) {
    return [finding('unsupported', 'ROOT_FOREIGN_KEY_INVENTORY_DRIFT', { unreviewed, missing })]
  }

  const inventory = finding('verified', 'ROOT_FOREIGN_KEY_INVENTORY_MATCH', { edges: physical.length })
  if (projectId === undefined) return [inventory]
  const counts = edges.map(([table, column, root]) => {
    const { scope, joins } = ownership[`${table}.${column}`] ?? ownership[table]
    const rows = db
      .prepare(
        `
      SELECT count(*) AS related,
             count(*) FILTER (WHERE rootProjectId IS NULL) AS unresolvedRoot,
             count(*) FILTER (WHERE ownerProjectId IS NULL) AS unresolvedOwner,
             count(*) FILTER (WHERE ownerProjectId <> rootProjectId) AS crossProject
        FROM (
          SELECT ${scope} AS ownerProjectId, r.targetProjectId AS rootProjectId
            FROM ${quoted(table)} s
            LEFT JOIN ${quoted(root)} r ON r.id = s.${quoted(column)}
            ${joins}
           WHERE s.${quoted(column)} IS NOT NULL
             AND (${scope} = ? OR r.targetProjectId = ? OR (${scope} IS NULL AND r.targetProjectId IS NULL))
           LIMIT ${rowLimit + 1}
        )
    `,
      )
      .get(projectId, projectId)
    return { edge: `${table}.${column} → ${root}.id`, ...rows }
  })
  const unsupported = counts.some(
    row => row.related > rowLimit || row.unresolvedRoot || row.unresolvedOwner || row.crossProject,
  )
  return [inventory, finding(unsupported ? 'unsupported' : 'verified', 'ROOT_FOREIGN_KEY_REFERENCE_CENSUS', { counts })]
}
