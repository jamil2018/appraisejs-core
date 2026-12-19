import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { verifiedDatabaseMigrations } from '../lib/migration-inventory.mjs'
import { inspectRootForeignKeyInventory } from './foreign-keys.mjs'
import { inspectAuthoredStepReferences, inspectDraftReferences } from './draft-references.mjs'
import { inspectRetainedReferences } from './retained-references.mjs'
import { inspectHistoricalReportEvidence } from './historical-report-evidence.mjs'
import { inspectOfficialRelease } from './official-release.mjs'
import { cleanProfileColumnsSql, cleanProfilePresenceSql, matchCleanProfile } from './clean-profile.mjs'
const storageV2 = JSON.parse(readFileSync(new URL('./storage-v2-pins.json', import.meta.url), 'utf8'))
import { measureInstalledLauncher } from './installed-launcher.mjs'
import { inspectStageWorkerReferences } from './stage-worker-references.mjs'

const maxFiles = 16000
const supportedInventoryVersion = 3
const maxBytes = 512 * 1024 * 1024
const rowLimit = 65536
const domains = ['LOCATOR', 'LOCATOR_GROUP', 'MODULE', 'TEST_CASE', 'TEST_SUITE']
const rootTables = ['Locator', 'LocatorGroup', 'Module', 'TestCase', 'TestSuite']
export const sha256 = value => createHash('sha256').update(value).digest('hex')
const digest = value => sha256(JSON.stringify(value))
const select = (status, code, details = {}) => ({ status, code, ...details })

function tree(root, paths, include) {
  const files = []
  let total = 0
  let visited = 0
  function visit(path) {
    if (++visited > maxFiles) throw new Error('Path count exceeds the review bound')
    const entry = lstatSync(join(root, path))
    if (entry.isDirectory()) {
      for (const name of readdirSync(join(root, path)).sort()) {
        const child = path + '/' + name
        if (include(child)) visit(child)
      }
    } else {
      if (!entry.isFile()) throw new Error('Review inputs must be regular files')
      total += entry.size
      if (total > maxBytes) throw new Error('Input byte count exceeds the review bound')
      files.push([path, sha256(readFileSync(join(root, path)))])
    }
  }
  for (const path of paths) visit(path)
  return { sha256: digest(files), fileCount: files.length }
}

export function sourceTree(root) {
  return tree(
    root,
    [
      'src',
      'scripts',
      'config',
      'prisma/schema.prisma',
      'prisma/migration-inventory.json',
      'prisma/migrations',
      'packages/cucumber-runtime/src',
      'packages/cucumber-runtime/package.json',
      'packages/appraisejs/src',
      'packages/appraisejs/package.json',
      'packages/locator-picker-companion/src',
      'packages/locator-picker-companion/package.json',
      'package.json',
      'package-lock.json',
      'next.config.ts',
      'tsconfig.json',
      'tsconfig.build.json',
      'cucumber.mjs',
    ],
    path =>
      !/(^|\/)(graphify-out|node_modules|\.git|\.next|__pycache__)(\/|$)/u.test(path) &&
      !/^scripts\/(first-scenario-review|tests|test-harness)(\/|$)/u.test(path) &&
      !/\.(db|db-wal|db-shm|db-journal|log|tsbuildinfo)$/u.test(path),
  )
}

function buildTree(build) {
  if (!lstatSync(build).isDirectory()) throw new Error('Expected a real Next build directory')
  for (const name of ['required-server-files.json', 'routes-manifest.json']) {
    if (!lstatSync(join(build, name)).isFile()) throw new Error('Missing Next runtime manifest')
  }
  const buildId = readFileSync(join(build, 'BUILD_ID'), 'utf8').trim()
  if (!/^[\w-]{8,128}$/u.test(buildId)) throw new Error('Missing valid Next.js build identity')
  const manifest = JSON.parse(readFileSync(join(build, 'server/app-paths-manifest.json'), 'utf8'))
  const routes = ['/(base)/authoring/page', '/(base)/authoring/drafts/[draftId]/page']
  for (const route of routes) {
    const file = manifest[route]
    if (
      typeof file !== 'string' ||
      !file.startsWith('app/') ||
      file.split('/').some(part => part === '..') ||
      file.includes('\\') ||
      !lstatSync(join(build, 'server', file)).isFile()
    ) {
      throw new Error('Build lacks the expected Authoring routes')
    }
  }
  return {
    buildId,
    ...tree(
      build,
      [
        'BUILD_ID',
        'server',
        'static',
        ...readdirSync(build)
          .filter(name => /\.(json|js)$/u.test(name))
          .sort(),
      ],
      () => true,
    ),
  }
}

export function databaseSchema(db) {
  const rows = db
    .prepare(
      `
    SELECT type, name, tbl_name, sql
    FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' AND tbl_name <> '_prisma_migrations'
    ORDER BY type, name
    LIMIT 2049
  `,
    )
    .all()
  if (rows.length > 2048) throw new Error('SQLite schema exceeds the review bound')
  return digest(rows)
}

function migrationLedger(db, expected) {
  const rows = db
    .prepare(
      `
    SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished,
      rolled_back_at IS NOT NULL AS rolledBack, applied_steps_count AS steps
    FROM _prisma_migrations ORDER BY migration_name LIMIT ?
  `,
    )
    .all(expected.length + 1)
  return (
    rows.length === expected.length &&
    rows.every(
      (row, i) =>
        row.name === expected[i].name &&
        row.checksum === expected[i].checksum &&
        row.finished === 1 &&
        row.rolledBack === 0 &&
        row.steps === 1,
    )
  )
}

function readProject(db, id, artifactExport) {
  const one = (sql, ...values) => db.prepare(sql).get(...values)
  const count = (sql, ...values) => {
    const value = one(`SELECT count(*) AS n FROM (${sql} LIMIT ${rowLimit + 1})`, ...values).n
    if (value > rowLimit) throw new Error('Project census exceeds bound')
    return value
  }
  const scoped = (table, suffix = '') => count(`SELECT 1 FROM "${table}" WHERE targetProjectId = ? ${suffix}`, id)

  if (!one('SELECT 1 FROM TargetProject WHERE id = ?', id)) return [select('unsupported', 'PROJECT_ID_NOT_FOUND')]

  const results = [select('verified', 'EXACT_PROJECT_ID_FOUND')]
  const coverage = db
    .prepare(
      `
    SELECT kind, protocolVersion, state, epoch FROM QualityJourneySharedResourceCoverage
    WHERE targetProjectId = ? ORDER BY kind LIMIT 6
  `,
    )
    .all(id)
  const exactDomains =
    coverage.length === 5 &&
    coverage.every(
      (row, i) =>
        row.kind === domains[i] && row.protocolVersion === 1 && Number.isSafeInteger(row.epoch) && row.epoch >= 0,
    )
  results.push(select(exactDomains ? 'verified' : 'unsupported', 'DOMAIN_IDENTITY_INVENTORY', { domains: coverage }))
  results.push(
    select(
      'unsupported',
      exactDomains && coverage.every(row => row.state === 'COMPLETE')
        ? 'EXISTING_COMPLETE_ROWS_HAVE_NO_QUALIFIED_ISSUER_IN_THIS_CHECK'
        : 'DOMAIN_COVERAGE_INCOMPLETE',
    ),
  )

  const roots = rootTables.map((table, i) => {
    const live = scoped(table)
    const missing = count(
      `
      SELECT 1 FROM "${table}" r WHERE r.targetProjectId = ? AND NOT EXISTS (
        SELECT 1 FROM QualityJourneySharedResourceGuard g
        WHERE g.kind = ? AND g.resourceId = r.id AND g.targetProjectId = r.targetProjectId AND g.resourceState = 'LIVE'
      )
    `,
      id,
      domains[i],
    )
    const extra = count(
      `
      SELECT 1 FROM QualityJourneySharedResourceGuard g
      WHERE g.targetProjectId = ? AND g.kind = ? AND g.resourceState = 'LIVE'
      AND NOT EXISTS (SELECT 1 FROM "${table}" r WHERE r.id = g.resourceId AND r.targetProjectId = g.targetProjectId)
    `,
      id,
      domains[i],
    )
    return { kind: domains[i], rows: live, missing, extra }
  })
  results.push(
    select(roots.some(row => row.missing || row.extra) ? 'unsupported' : 'verified', 'LIVE_GUARD_IDENTITY_CHECK', {
      roots,
    }),
  )

  const drafts = scoped('AuthoringScenarioDraft')
  const attachable = count(
    `
    SELECT 1 FROM AuthoringScenarioDraft d
    JOIN TestSuite s ON d.suiteId = s.id AND d.targetProjectId = s.targetProjectId AND s.archivedAt IS NULL
    JOIN Module m ON s.moduleId = m.id AND m.targetProjectId = d.targetProjectId AND m.archivedAt IS NULL
    WHERE d.targetProjectId = ?
  `,
    id,
  )
  const unavailableDrafts = drafts - attachable
  results.push(
    select(unavailableDrafts ? 'unsupported' : 'verified', 'DRAFT_SUITE_IDENTITY_CHECK', {
      drafts,
      activeSameProjectSuites: attachable,
      unavailableDrafts,
    }),
  )
  if (!attachable) results.push(select('unsupported', 'NO_SAVED_DRAFT_FOR_EXISTING_ACTIVE_SUITE'))
  results.push(inspectDraftReferences(db, id))
  results.push(inspectAuthoredStepReferences(db, id))
  results.push(select('not_yet_inventoried', 'DRAFT_CONTENT_AND_EXACT_STEP_READINESS_NOT_QUALIFIED'))

  const foreign = {
    draftSuite: count(
      `
      SELECT 1 FROM AuthoringScenarioDraft d JOIN TestSuite s ON d.suiteId = s.id
      WHERE (d.targetProjectId = ? OR s.targetProjectId = ?) AND d.targetProjectId <> s.targetProjectId
    `,
      id,
      id,
    ),
    suiteModule: count(
      `
      SELECT 1 FROM TestSuite s JOIN Module m ON s.moduleId = m.id
      WHERE (s.targetProjectId = ? OR m.targetProjectId = ?) AND s.targetProjectId <> m.targetProjectId
    `,
      id,
      id,
    ),
    suiteCase: count(
      `
      SELECT 1 FROM _TestSuiteTestCases e JOIN TestCase c ON c.id = e.A JOIN TestSuite s ON s.id = e.B
      WHERE (c.targetProjectId = ? OR s.targetProjectId = ?) AND c.targetProjectId <> s.targetProjectId
    `,
      id,
      id,
    ),
    conversationDraft: count(
      `
      SELECT 1 FROM ProjectConversation c JOIN QualityJourneyDraft d ON c.journeyDraftId = d.id
      WHERE (c.targetProjectId = ? OR d.targetProjectId = ?) AND c.targetProjectId <> d.targetProjectId
    `,
      id,
      id,
    ),
    authoredHistory: count(
      `
      SELECT 1 FROM TestRunTestCase e JOIN TestRun r ON r.id = e.testRunId
      JOIN TestCase c ON c.id = e.testCaseId
      WHERE (r.targetProjectId = ? OR c.targetProjectId = ?) AND r.targetProjectId <> c.targetProjectId
    `,
      id,
      id,
    ),
  }
  results.push(
    select(Object.values(foreign).some(Boolean) ? 'unsupported' : 'verified', 'KNOWN_CROSS_PROJECT_EDGES', {
      counts: foreign,
    }),
  )

  const lineage = {
    journeys: scoped('QualityJourney'),
    managedSlots: scoped('QualityJourneyManagedWorkerSlot', 'AND journeyId IS NOT NULL'),
    managedWaits: scoped('QualityJourneyManagedWorkerWait'),
    stagePins: scoped('JourneyStagePin'),
    draftJourneyPointers: scoped(
      'QualityJourneyDraft',
      'AND (confirmedJourneyId IS NOT NULL OR predecessorJourneyId IS NOT NULL)',
    ),
  }
  results.push(
    select(Object.values(lineage).some(Boolean) ? 'unsupported' : 'verified', 'KNOWN_JOURNEY_LINEAGE', {
      counts: lineage,
    }),
  )
  const unresolvedLineage = {
    conversationReads: count(
      `
      SELECT 1 FROM ProjectConversationRead r
      LEFT JOIN ProjectConversation c ON c.id = r.conversationId
      LEFT JOIN ProjectConversation blocked ON blocked.id = r.blockedConversationId
      LEFT JOIN ProjectConversationMessage m ON m.id = r.messageId
      LEFT JOIN ProjectConversation owner ON owner.id = m.conversationId
      WHERE (c.targetProjectId = ? OR blocked.targetProjectId = ? OR owner.targetProjectId = ?)
      AND (c.id IS NULL OR m.id IS NULL OR m.conversationId <> r.conversationId OR
        (r.blockedConversationId IS NOT NULL AND r.blockedConversationId <> r.conversationId))
    `,
      id,
      id,
      id,
    ),
    stagePins: count(
      `
      SELECT 1 FROM JourneyStagePin p
      LEFT JOIN JourneyStageVersion v ON v.id = p.stageVersionId
      LEFT JOIN QualityJourney j ON j.id = p.journeyId
      WHERE (p.targetProjectId = ? OR v.targetProjectId = ? OR j.targetProjectId = ?)
      AND (v.id IS NULL OR j.id IS NULL OR v.targetProjectId <> p.targetProjectId OR
        j.targetProjectId <> p.targetProjectId OR v.insertionPoint <> p.insertionPoint)
    `,
      id,
      id,
      id,
    ),
    workerWaits: count(
      `
      SELECT 1 FROM QualityJourneyManagedWorkerWait w LEFT JOIN QualityJourney j ON j.id = w.journeyId
      WHERE (w.targetProjectId = ? OR j.targetProjectId = ?)
        AND (j.id IS NULL OR j.targetProjectId <> w.targetProjectId)
    `,
      id,
      id,
    ),
  }
  results.push(
    select(Object.values(unresolvedLineage).some(Boolean) ? 'unsupported' : 'verified', 'KNOWN_REFERENCE_SCOPE_CHECK', {
      counts: unresolvedLineage,
    }),
  )
  const conflicts = {
    preparingUses: scoped('QualityJourneySharedResourceUse', "AND state = 'PREPARING'"),
    unreleasedUses: scoped('QualityJourneySharedResourceUse', "AND state <> 'RELEASED'"),
    protectedClaims: count(
      `
      SELECT 1 FROM QualityJourneySharedResourceClaim c
      LEFT JOIN QualityJourneySharedResourceUse u
        ON c.useId = u.id AND c.targetProjectId = u.targetProjectId AND c.journeyId = u.journeyId
      WHERE c.targetProjectId = ? AND (c.state <> 'RELEASED' OR u.state IS NULL OR u.state <> 'RELEASED')
    `,
      id,
    ),
    retainedUses: scoped('QualityJourneySharedResourceUse'),
    retainedClaims: scoped('QualityJourneySharedResourceClaim'),
  }
  results.push(
    select(Object.values(conflicts).some(Boolean) ? 'unsupported' : 'verified', 'USE_AND_CLAIM_CENSUS', {
      counts: conflicts,
    }),
  )
  const history = {
    runs: scoped('TestRun'),
    completedRunsWithoutReport: scoped(
      'TestRun',
      'AND completedAt IS NOT NULL AND NOT EXISTS (SELECT 1 FROM Report WHERE testRunId = TestRun.id AND targetProjectId = TestRun.targetProjectId)',
    ),
    reports: scoped('Report'),
    ensureReceipts: scoped('QualityJourneyLocatorEnsureReceipt'),
  }
  results.push(
    select(Object.values(history).some(Boolean) ? 'unsupported' : 'verified', 'KNOWN_RETAINED_HISTORY', {
      counts: history,
    }),
  )
  return [
    ...results,
    ...inspectRetainedReferences(db, id),
    ...inspectStageWorkerReferences(db, id),
    inspectHistoricalReportEvidence(db, id, artifactExport),
  ]
}

export function inspect({ root, build, database, projectId, reviewed, inventory, manifest, artifactExport }) {
  const checks = []
  const artifacts = {}
  function check(area, code, fn) {
    try {
      return fn()
    } catch {
      checks.push({ area, ...select('unsupported', code) })
      return undefined
    }
  }
  check('source', 'SOURCE_TREE_UNREADABLE', () => {
    artifacts.source = sourceTree(root)
    checks.push({
      area: 'source',
      ...select(
        artifacts.source.sha256 === reviewed.source.sha256 ? 'verified' : 'unsupported',
        artifacts.source.sha256 === reviewed.source.sha256
          ? 'REVIEWED_SOURCE_SNAPSHOT_MATCH'
          : 'REVIEWED_SOURCE_SNAPSHOT_STALE',
      ),
    })
    for (const [area, paths] of Object.entries(reviewed.entries)) {
      for (const [path, expected] of Object.entries(paths)) {
        const file = join(root, path)
        let actual = null
        try {
          if (lstatSync(file).isFile()) actual = sha256(readFileSync(file))
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
        checks.push({
          area,
          ...select(
            actual === expected ? 'verified' : 'unsupported',
            actual === expected ? 'REVIEWED_FILE_MATCH' : 'REVIEWED_FILE_CHANGED_OR_MISSING',
            { path },
          ),
        })
      }
    }
  })
  check('build', 'BUILD_ARTIFACTS_MISSING_OR_UNSUPPORTED', () => {
    artifacts.build = buildTree(build)
    checks.push({ area: 'build', ...select('verified', 'NEXT_SERVER_ARTIFACTS_FINGERPRINTED') })
  })
  if (inventory)
    check('build', 'INSTALL_SOURCE_OR_VERIFIER_UNREADABLE', () => {
      const installRoot = dirname(build)
      artifacts.installedSource = sourceTree(installRoot)
      artifacts.installedRuntime = tree(
        installRoot,
        [
          'public',
          'packages/cucumber-runtime/dist',
          'packages/appraisejs/dist',
          'packages/locator-picker-companion/dist',
        ],
        () => true,
      )
      artifacts.installedPrismaSchemaSha256 = sha256(readFileSync(join(installRoot, 'prisma/schema.prisma')))
      artifacts.installedMigrationsSha256 = digest(verifiedDatabaseMigrations(installRoot))
      artifacts.verifier = tree(
        root,
        ['scripts/first-scenario-review', 'scripts/lib/migration-inventory.mjs', 'packages/cucumber-runtime/dist'],
        () => true,
      )
      const installedSourceMatches = isDeepStrictEqual(artifacts.installedSource, artifacts.source)
      checks.push({
        area: 'build',
        ...select(
          installedSourceMatches ? 'verified' : 'unsupported',
          'INSTALLED_SOURCE_MATCHES_REVIEWED_SOURCE',
        ),
      })
    })
  if (manifest?.signature) {
    check('build', 'INSTALLED_LAUNCHER_INPUTS_UNAVAILABLE', () => {
      try {
        artifacts.installedLauncher = measureInstalledLauncher(dirname(build), build)
        checks.push({ area: 'build', ...select('verified', 'INSTALLED_LAUNCHER_RESOLUTIONS_MEASURED') })
      } catch (error) {
        if (error.code === 'NEXT_TRACE_REFERENCES_UNREVIEWED_INPUTS')
          checks.push({ area: 'build', ...select('unsupported', error.code, { counts: error.counts }) })
        else if (error.code?.startsWith('INSTALLED_LAUNCHER_'))
          checks.push({ area: 'build', ...select('unsupported', error.code) })
        else throw error
      }
    })
  }
  let expected
  check('schema', 'REVIEWED_MIGRATION_SOURCE_INVALID', () => {
    expected = verifiedDatabaseMigrations(root)
    artifacts.prismaSchemaSha256 = sha256(readFileSync(join(root, 'prisma/schema.prisma')))
    artifacts.migrationsSha256 = digest(expected)
    checks.push({
      area: 'schema',
      ...select(
        artifacts.prismaSchemaSha256 === reviewed.prismaSchemaSha256 &&
          artifacts.migrationsSha256 === reviewed.migrationsSha256
          ? 'verified'
          : 'unsupported',
        'REVIEWED_SCHEMA_AND_MIGRATIONS_MATCH_CHECK',
      ),
    })
  })
  check('project', 'READ_ONLY_DATABASE_INSPECTION_REFUSED', () => {
    if (!lstatSync(database).isFile()) throw new Error('Expected an existing SQLite file')
    if (['-wal', '-shm', '-journal'].some(suffix => existsSync(database + suffix))) {
      checks.push({ area: 'project', ...select('unsupported', 'OFFLINE_SNAPSHOT_REQUIRED_SQLITE_SIDECAR_PRESENT') })
      return
    }
    const db = new DatabaseSync(database, { readOnly: true, enableDoubleQuotedStringLiterals: false })
    try {
      db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; BEGIN')
      artifacts.sqliteSchemaSha256 = databaseSchema(db)
      // Forensic support for both ledgers does not promote either to signed publication authority.
      const upgraded = artifacts.sqliteSchemaSha256 === storageV2.sqliteSchemaSha256
      const original = artifacts.sqliteSchemaSha256 === reviewed.sqliteSchemaSha256 && !upgraded
      const schemaMatches = original || upgraded
      const originalLedger = expected?.filter(row => row.name !== storageV2.migrationName)
      const ledgerMatches = upgraded
        ? expected && artifacts.migrationsSha256 === storageV2.migrationsSha256 && migrationLedger(db, expected)
        : originalLedger && digest(originalLedger) === reviewed.migrationsSha256 && migrationLedger(db, originalLedger)
      checks.push({
        area: 'schema',
        ...select(
          schemaMatches ? 'verified' : 'unsupported',
          schemaMatches ? 'SQLITE_SCHEMA_MATCH' : 'SQLITE_SCHEMA_DRIFT',
        ),
      })
      checks.push({
        area: 'schema',
        ...select(
          ledgerMatches ? 'verified' : 'unsupported',
          ledgerMatches ? 'MIGRATION_LEDGER_MATCH' : 'MIGRATION_LEDGER_INCOMPLETE_OR_DRIFTED',
        ),
      })
      const exactSchema = schemaMatches && ledgerMatches
      check('reader', 'ROOT_FOREIGN_KEY_CENSUS_UNAVAILABLE', () => {
        const scopedProject = exactSchema && db.prepare('SELECT 1 FROM TargetProject WHERE id = ?').get(projectId)
        checks.push(...inspectRootForeignKeyInventory(db, scopedProject ? projectId : undefined))
      })
      if (exactSchema) {
        const { mustBeEmpty, ...profile } = matchCleanProfile(db.prepare(cleanProfileColumnsSql).all(), upgraded ? 2 : 1)
        checks.push({ area: 'schema', ...select(profile.exact ? 'verified' : 'unsupported',
          'CLEAN_PROFILE_V2_SCHEMA_CENSUS', { profile }) })
        if (profile.exact) {
          const occupied = mustBeEmpty.filter(model => db.prepare(cleanProfilePresenceSql(model)).get().present !== 0)
          checks.push({ area: 'project', ...select(occupied.length ? 'unsupported' : 'verified',
            'CLEAN_PROFILE_V2_EXCLUDED_TABLE_PRESENCE', { occupied, checkedTables: mustBeEmpty.length }) })
        }
        const projectChecks = readProject(db, projectId, artifactExport)
        checks.push(...projectChecks.map(item => ({ area: 'project', ...item })))
        const liveRows = projectChecks.find(item => item.code === 'LIVE_GUARD_IDENTITY_CHECK')
        const domainRows = projectChecks.find(item => item.code === 'DOMAIN_IDENTITY_INVENTORY')
        const draftBytes = db
          .prepare(
            `
          SELECT coalesce(sum(length(CAST(contentJson AS BLOB))), 0) AS bytes
          FROM AuthoringScenarioDraft WHERE targetProjectId = ?
        `,
          )
          .get(projectId).bytes
        if (liveRows && domainRows && draftBytes <= 1_048_576) {
          const rows = [
            ['QualityJourneySharedResourceCoverage', 'kind, protocolVersion'],
            ['QualityJourneySharedResourceGuard', 'kind, resourceId'],
            ['QualityJourneySharedResourceUse', 'id'],
            ['QualityJourneySharedResourceClaim', 'id'],
            ['AuthoringScenarioDraft', 'id'],
          ].map(([table, order]) =>
            db
              .prepare(
                `
            SELECT * FROM "${table}" WHERE targetProjectId = ? ORDER BY ${order} LIMIT ?
          `,
              )
              .all(projectId, rowLimit + 1),
          )
          if (rows.every(group => group.length <= rowLimit)) {
            artifacts.reconciliationObservation = digest({ projectId, rows, projectChecks })
          } else {
            checks.push({
              area: 'reconciliation',
              ...select('unsupported', 'RECONCILIATION_OBSERVATION_EXCEEDS_BOUND'),
            })
          }
        }
      }
    } finally {
      db.close()
    }
  })
  if (
    inventory &&
    artifacts.source &&
    artifacts.installedSource &&
    artifacts.installedRuntime &&
    artifacts.verifier &&
    artifacts.installedMigrationsSha256 &&
    artifacts.build &&
    artifacts.prismaSchemaSha256 &&
    artifacts.migrationsSha256 &&
    artifacts.sqliteSchemaSha256
  ) {
    artifacts.bindingInputs = {
      version: 1,
      inventoryVersion: reviewed.version,
      inventorySha256: sha256(inventory),
      reviewedSource: artifacts.source,
      installedSource: artifacts.installedSource,
      installedRuntime: artifacts.installedRuntime,
      verifier: artifacts.verifier,
      build: artifacts.build,
      prismaSchemaSha256: artifacts.prismaSchemaSha256,
      migrationsSha256: artifacts.migrationsSha256,
      sqliteSchemaSha256: artifacts.sqliteSchemaSha256,
    }
  }
  if (manifest)
    check('build', 'PINNED_MANIFEST_INVALID', () => {
      if (!manifest.signature && sha256(manifest.bytes) !== manifest.pin) {
        checks.push({ area: 'build', ...select('unsupported', 'MANIFEST_PIN_MISMATCH') })
        return
      }
      const required = [
        'REVIEWED_SOURCE_SNAPSHOT_MATCH',
        'REVIEWED_SCHEMA_AND_MIGRATIONS_MATCH_CHECK',
        'SQLITE_SCHEMA_MATCH',
        'MIGRATION_LEDGER_MATCH',
      ]
      const reviewedFactsMatch =
        reviewed.version === supportedInventoryVersion &&
        isDeepStrictEqual(JSON.parse(inventory.toString('utf8')), reviewed) &&
        required.every(code => checks.some(row => row.code === code && row.status === 'verified')) &&
        artifacts.installedPrismaSchemaSha256 === artifacts.prismaSchemaSha256 &&
        artifacts.installedMigrationsSha256 === artifacts.migrationsSha256 &&
        checks.filter(row => row.code === 'REVIEWED_FILE_MATCH').length ===
          Object.values(reviewed.entries).reduce((total, entries) => total + Object.keys(entries).length, 0)
      if (manifest.signature) {
        const installedSourceMatches = checks.some(
          row => row.code === 'INSTALLED_SOURCE_MATCHES_REVIEWED_SOURCE' && row.status === 'verified',
        )
        const binding =
          reviewedFactsMatch && installedSourceMatches && artifacts.bindingInputs && artifacts.installedLauncher
            ? { ...artifacts.bindingInputs, installedLauncher: artifacts.installedLauncher }
            : undefined
        checks.push({
          area: 'build',
          ...inspectOfficialRelease(manifest.bytes, manifest.signature, binding, dirname(build)),
        })
        return
      }
      const expectedBinding = JSON.parse(manifest.bytes.toString('utf8'))
      const matches =
        artifacts.bindingInputs && reviewedFactsMatch && isDeepStrictEqual(expectedBinding, artifacts.bindingInputs)
      checks.push({
        area: 'build',
        ...select(
          matches ? 'verified' : 'unsupported',
          matches ? 'PINNED_ARTIFACT_INPUTS_MATCH' : 'PINNED_ARTIFACT_INPUTS_DRIFT',
        ),
      })
    })
  for (const [area, code] of [
    ['build', 'BUILD_TO_REVIEWED_SOURCE_PROVENANCE_UNAVAILABLE'],
    ['writer', 'COMPLETE_WRITER_CLOSURE_NOT_INVENTORIED'],
    ['reader', 'UNFILTERED_INCOMING_EDGES_NOT_INVENTORIED'],
    ['source', 'FULL_TYPED_QUERY_AND_EXTRACTOR_CENSUS_NOT_INVENTORIED'],
    ['reconciliation', 'TRUSTED_ISSUER_AND_TRANSACTIONAL_RECONCILIATION_UNAVAILABLE'],
  ])
    checks.push({ area, ...select(code.endsWith('UNAVAILABLE') ? 'unsupported' : 'not_yet_inventoried', code) })
  checks.push({
    area: 'schema',
    ...select('not_yet_inventoried', 'SCHEMA_CLASSIFICATION_REMAINS_OPEN', { models: reviewed.openModels }),
  })
  return { outcome: 'BLOCKED', projectId, inventoryVersion: reviewed.version, artifacts, checks }
}
